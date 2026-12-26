// Reports processes holding handles (including working directories) to a batch of filesystem paths.
// Uses NtQueryInformationFile(FileProcessIdsUsingFileInformation) + NtQuerySystemInformation so it
// never calls OpenProcess, ReadProcessMemory, PowerShell, or WMI.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winternl.h>

#include "path-process-ids.h"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace {

constexpr ULONG kFileProcessIdsUsingFileInformation = 47;
constexpr ULONG kSystemProcessInformation = 5;
constexpr ULONG kInitialFilePidBytes = 4096;
constexpr ULONG kMaxFilePidBytes = 256 * 1024;
constexpr ULONG kMaxProcessTableBytes = 16 * 1024 * 1024;
const NTSTATUS kStatusInfoLengthMismatch = static_cast<NTSTATUS>(0xC0000004L);
const NTSTATUS kStatusBufferOverflow = static_cast<NTSTATUS>(0x80000005L);

struct FileProcessIdsUsingFileInfo {
  ULONG NumberOfProcessIdsInList;
  ULONG_PTR ProcessIdList[1];
};

typedef NTSTATUS(NTAPI* NtQueryInformationFileFn)(HANDLE FileHandle,
                                                  PIO_STATUS_BLOCK IoStatusBlock,
                                                  PVOID FileInformation,
                                                  ULONG Length,
                                                  ULONG FileInformationClass);

typedef NTSTATUS(NTAPI* NtQuerySystemInformationFn)(ULONG SystemInformationClass,
                                                    PVOID SystemInformation,
                                                    ULONG SystemInformationLength,
                                                    PULONG ReturnLength);

NtQueryInformationFileFn NtQueryInformationFileEntry() {
  static const NtQueryInformationFileFn entry = []() -> NtQueryInformationFileFn {
    HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    return ntdll == nullptr
               ? nullptr
               : reinterpret_cast<NtQueryInformationFileFn>(
                     GetProcAddress(ntdll, "NtQueryInformationFile"));
  }();
  return entry;
}

NtQuerySystemInformationFn NtQuerySystemInformationEntry() {
  static const NtQuerySystemInformationFn entry = []() -> NtQuerySystemInformationFn {
    HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    return ntdll == nullptr
               ? nullptr
               : reinterpret_cast<NtQuerySystemInformationFn>(
                     GetProcAddress(ntdll, "NtQuerySystemInformation"));
  }();
  return entry;
}

struct HandleGuard {
  HANDLE handle = INVALID_HANDLE_VALUE;
  ~HandleGuard() {
    if (handle != nullptr && handle != INVALID_HANDLE_VALUE) {
      CloseHandle(handle);
    }
  }
};

void CollectPathPids(const std::u16string& path,
                     NtQueryInformationFileFn queryFile,
                     std::vector<ULONG_PTR>& buffer,
                     std::unordered_set<uint32_t>& seenPids,
                     std::vector<uint32_t>& orderedPids) {
  if (path.empty()) {
    return;
  }
  // FILE_FLAG_OPEN_REPARSE_POINT avoids following symlinks/junctions outside the queried tree.
  HandleGuard file{CreateFileW(reinterpret_cast<LPCWSTR>(path.c_str()),
                               FILE_READ_ATTRIBUTES,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                               nullptr,
                               OPEN_EXISTING,
                               FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                               nullptr)};
  if (file.handle == INVALID_HANDLE_VALUE) {
    return;
  }

  ULONG bufferBytes = kInitialFilePidBytes;
  for (int attempt = 0; attempt < 7; attempt++) {
    buffer.resize(bufferBytes / sizeof(ULONG_PTR));
    const ULONG length = static_cast<ULONG>(buffer.size() * sizeof(ULONG_PTR));
    IO_STATUS_BLOCK iosb{};
    const NTSTATUS status = queryFile(
        file.handle, &iosb, buffer.data(), length, kFileProcessIdsUsingFileInformation);
    if (status == kStatusInfoLengthMismatch || status == kStatusBufferOverflow) {
      if (bufferBytes >= kMaxFilePidBytes) {
        return;
      }
      bufferBytes *= 2;
      continue;
    }
    if (!NT_SUCCESS(status)) {
      return;
    }
    if (length < offsetof(FileProcessIdsUsingFileInfo, ProcessIdList)) {
      return;
    }
    const auto* info = reinterpret_cast<const FileProcessIdsUsingFileInfo*>(buffer.data());
    const size_t maxEntries =
        (length - offsetof(FileProcessIdsUsingFileInfo, ProcessIdList)) / sizeof(ULONG_PTR);
    const size_t count =
        info->NumberOfProcessIdsInList < maxEntries ? info->NumberOfProcessIdsInList : maxEntries;
    for (size_t i = 0; i < count; i++) {
      const ULONG_PTR rawPid = info->ProcessIdList[i];
      if (rawPid == 0 || rawPid > UINT32_MAX) {
        continue;
      }
      const uint32_t pid = static_cast<uint32_t>(rawPid);
      if (seenPids.insert(pid).second) {
        orderedPids.push_back(pid);
      }
    }
    return;
  }
}

std::unordered_map<uint32_t, std::u16string> ResolveProcessImageNames(
    const std::unordered_set<uint32_t>& targetPids) {
  std::unordered_map<uint32_t, std::u16string> names;
  if (targetPids.empty()) {
    return names;
  }
  NtQuerySystemInformationFn querySystem = NtQuerySystemInformationEntry();
  if (querySystem == nullptr) {
    return names;
  }

  static std::atomic<ULONG> sizeHint{256 * 1024};
  std::vector<ULONGLONG> buffer;
  ULONG bytes = 0;
  bool ok = false;
  for (int attempt = 0; attempt < 4; attempt++) {
    ULONG desired = sizeHint.load();
    if (desired < 64 * 1024) {
      desired = 64 * 1024;
    }
    if (desired > kMaxProcessTableBytes) {
      desired = kMaxProcessTableBytes;
    }
    buffer.resize(desired / sizeof(ULONGLONG));
    bytes = static_cast<ULONG>(buffer.size() * sizeof(ULONGLONG));
    ULONG needed = 0;
    const NTSTATUS status = querySystem(kSystemProcessInformation, buffer.data(), bytes, &needed);
    if (status != kStatusInfoLengthMismatch) {
      ok = NT_SUCCESS(status);
      break;
    }
    ULONG next = (needed > bytes ? needed : bytes) + 64 * 1024;
    if (next > kMaxProcessTableBytes) {
      next = kMaxProcessTableBytes;
    }
    sizeHint.store(next);
  }
  if (!ok) {
    return names;
  }

  const auto* base = reinterpret_cast<const unsigned char*>(buffer.data());
  size_t offset = 0;
  while (offset + sizeof(SYSTEM_PROCESS_INFORMATION) <= bytes) {
    const auto& entry = *reinterpret_cast<const SYSTEM_PROCESS_INFORMATION*>(base + offset);
    const uintptr_t rawPid = reinterpret_cast<uintptr_t>(entry.UniqueProcessId);
    if (rawPid > 0 && rawPid <= UINT32_MAX) {
      const uint32_t pid = static_cast<uint32_t>(rawPid);
      if (targetPids.find(pid) != targetPids.end()) {
        const auto* image = reinterpret_cast<const unsigned char*>(entry.ImageName.Buffer);
        const size_t imageBytes = entry.ImageName.Length;
        const bool imageInBuffer = image != nullptr && imageBytes > 0 &&
                                   (imageBytes % sizeof(wchar_t)) == 0 && image >= base &&
                                   image <= base + bytes &&
                                   imageBytes <= static_cast<size_t>(base + bytes - image);
        if (imageInBuffer) {
          names.emplace(pid, std::u16string(reinterpret_cast<const char16_t*>(entry.ImageName.Buffer),
                                            imageBytes / sizeof(char16_t)));
        }
      }
    }
    if (entry.NextEntryOffset == 0 || entry.NextEntryOffset > bytes - offset) {
      break;
    }
    offset += entry.NextEntryOffset;
  }
  return names;
}

struct PathProcessResult {
  uint32_t pid;
  std::u16string name;
};

class ProcessesUsingPathsWorker : public Napi::AsyncWorker {
 public:
  ProcessesUsingPathsWorker(Napi::Env env, std::vector<std::u16string> paths)
      : Napi::AsyncWorker(env),
        deferred_(Napi::Promise::Deferred::New(env)),
        paths_(std::move(paths)) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    NtQueryInformationFileFn queryFile = NtQueryInformationFileEntry();
    if (queryFile == nullptr) {
      return;
    }
    std::vector<ULONG_PTR> filePidBuffer;
    std::unordered_set<uint32_t> seenPids;
    std::vector<uint32_t> orderedPids;
    for (const auto& path : paths_) {
      CollectPathPids(path, queryFile, filePidBuffer, seenPids, orderedPids);
    }
    if (orderedPids.empty()) {
      return;
    }
    auto names = ResolveProcessImageNames(seenPids);
    results_.reserve(orderedPids.size());
    for (uint32_t pid : orderedPids) {
      auto it = names.find(pid);
      results_.push_back(PathProcessResult{pid, it == names.end() ? std::u16string{} : it->second});
    }
  }

  void OnOK() override {
    auto env = Env();
    auto list = Napi::Array::New(env, results_.size());
    for (uint32_t i = 0; i < results_.size(); i++) {
      auto item = Napi::Object::New(env);
      item.Set("pid", Napi::Number::New(env, static_cast<double>(results_[i].pid)));
      item.Set("name", Napi::String::New(env, results_[i].name));
      list.Set(i, item);
    }
    deferred_.Resolve(list);
  }

 private:
  Napi::Promise::Deferred deferred_;
  std::vector<std::u16string> paths_;
  std::vector<PathProcessResult> results_;
};

}  // namespace

Napi::Value ProcessesUsingPathsAsync(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  if (info.Length() < 1 || !info[0].IsArray()) {
    Napi::TypeError::New(env, "processesUsingPathsAsync(paths: string[])")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto input = info[0].As<Napi::Array>();
  const uint32_t length = input.Length();
  std::vector<std::u16string> paths;
  paths.reserve(length);
  for (uint32_t i = 0; i < length; i++) {
    auto value = input.Get(i);
    if (!value.IsString()) {
      Napi::TypeError::New(env, "processesUsingPathsAsync(paths: string[])")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    paths.push_back(value.As<Napi::String>().Utf16Value());
  }
  if (paths.empty()) {
    auto deferred = Napi::Promise::Deferred::New(env);
    deferred.Resolve(Napi::Array::New(env, 0));
    return deferred.Promise();
  }
  auto* worker = new ProcessesUsingPathsWorker(env, std::move(paths));
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
