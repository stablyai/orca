#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winioctl.h>
#include <winternl.h>
#include <napi.h>

#include <algorithm>
#include <array>
#include <memory>
#include <string>

namespace {

using Handle = std::unique_ptr<void, decltype(&CloseHandle)>;

// winternl.h omits NtQueryVolumeInformationFile and FileFsDeviceInformation (WDK).
bool LocalDisk(HANDLE root) {
  using QueryVolume = NTSTATUS(NTAPI*)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, ULONG);
  const auto query = reinterpret_cast<QueryVolume>(
      GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtQueryVolumeInformationFile"));
  constexpr ULONG deviceInformation = 4;
  constexpr ULONG remoteDevice = 0x10;
  struct { ULONG type; ULONG characteristics; } device{};
  IO_STATUS_BLOCK io{};
  return query && query(root, &io, &device, sizeof(device), deviceInformation) == 0 &&
         io.Information == sizeof(device) && device.type == FILE_DEVICE_DISK &&
         !(device.characteristics & remoteDevice);
}

// The only absolute open is a disk volume root. Every subsequent name is one component.
Handle Open(HANDLE parent, const std::wstring& name, bool directory) {
  const auto open = reinterpret_cast<decltype(&NtOpenFile)>(
      GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtOpenFile"));
  Handle handle(nullptr, CloseHandle);
  if (!open || name.empty() || name.size() > 255 || name == L"." || name == L".." ||
      (parent && (name.find_first_of(L"\\/:") != std::wstring::npos ||
                  name.back() == L'.' || name.back() == L' '))) {
    return handle;
  }
  UNICODE_STRING part{};
  part.Length = part.MaximumLength = static_cast<USHORT>(name.size() * sizeof(wchar_t));
  part.Buffer = const_cast<PWSTR>(name.c_str());
  OBJECT_ATTRIBUTES attrs{};
  attrs.Length = sizeof(attrs);
  attrs.RootDirectory = parent;
  attrs.ObjectName = &part;
  attrs.Attributes = OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE;
  IO_STATUS_BLOCK io{};
  HANDLE raw = nullptr;
  const ULONG options = FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT |
                        (directory ? FILE_DIRECTORY_FILE : FILE_NON_DIRECTORY_FILE);
  const ACCESS_MASK access = SYNCHRONIZE | FILE_READ_ATTRIBUTES |
                             (directory ? FILE_TRAVERSE : FILE_READ_DATA);
  if (open(&raw, access, &attrs, &io, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
           options) != 0) {
    return handle;
  }
  handle.reset(raw);
  BY_HANDLE_FILE_INFORMATION info{};
  if (GetFileType(raw) != FILE_TYPE_DISK || !GetFileInformationByHandle(raw, &info) ||
      (info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE |
                                FILE_ATTRIBUTE_OFFLINE)) ||
      !!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != directory ||
      (!directory && !info.nFileIndexHigh && !info.nFileIndexLow)) {
    handle.reset();
  }
  return handle;
}

class ProjectAgentsMdWorker final : public Napi::AsyncWorker {
 public:
  ProjectAgentsMdWorker(Napi::Env env, const std::u16string& root, bool probe)
      : Napi::AsyncWorker(env), result_(Napi::Promise::Deferred::New(env)),
        path_(root.begin(), root.end()), probe_(probe) {}

  Napi::Promise Promise() { return result_.Promise(); }

  void Execute() override {
    std::replace(path_.begin(), path_.end(), L'/', L'\\');
    if (path_.size() < 3 || path_.size() > 32767 || path_.find(L'\0') != std::wstring::npos ||
        !((path_[0] >= L'A' && path_[0] <= L'Z') || (path_[0] >= L'a' && path_[0] <= L'z')) ||
        path_[1] != L':' || path_[2] != L'\\') {
      return;
    }

    // Pin the current device name. Never resolve the drive letter again for this operation.
    wchar_t mapping[1024]{};
    if (!QueryDosDeviceW(path_.substr(0, 2).c_str(), mapping, 1024)) return;
    const std::wstring target(mapping);
    const std::wstring prefix = L"\\Device\\HarddiskVolume";
    if (target.compare(0, prefix.size(), prefix) != 0 || target.size() == prefix.size() ||
        target.find_first_not_of(L"0123456789", prefix.size()) != std::wstring::npos) {
      return;
    }
    auto current = Open(nullptr, target + L"\\", true);
    if (!current || !LocalDisk(current.get())) return;
    for (size_t start = 3; start < path_.size();) {
      const auto end = path_.find(L'\\', start);
      current = Open(current.get(), path_.substr(start, end - start), true);
      if (!current) return;
      if (end == std::wstring::npos) break;
      start = end + 1;
    }
    if (probe_) {
      ok_ = true;
      return;
    }
    auto file = Open(current.get(), L"AGENTS.md", false);
    ok_ = file && ReadFile(file.get(), bytes_.data(), static_cast<DWORD>(bytes_.size()),
                           &length_, nullptr);
  }

  void OnOK() override {
    if (!ok_) {
      result_.Resolve(Env().Null());
      return;
    }
    result_.Resolve(Napi::Buffer<BYTE>::Copy(Env(), bytes_.data(), length_));
  }

 private:
  Napi::Promise::Deferred result_;
  std::wstring path_;
  bool probe_;
  bool ok_ = false;
  DWORD length_ = 0;
  std::array<BYTE, 32768> bytes_{};
};

}  // namespace

Napi::Value ProjectAgentsMdAsync(const Napi::CallbackInfo& info) {
  if (info.Length() != 2 || !info[0].IsString() || !info[1].IsBoolean()) {
    Napi::TypeError::New(info.Env(), "Expected a checkout path and a probe flag")
        .ThrowAsJavaScriptException();
    return info.Env().Undefined();
  }
  auto* worker = new ProjectAgentsMdWorker(info.Env(), info[0].As<Napi::String>().Utf16Value(),
                                          info[1].As<Napi::Boolean>().Value());
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
