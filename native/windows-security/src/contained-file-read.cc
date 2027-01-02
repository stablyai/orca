// Bounded handle-bound regular-file reads on Windows: opens with FILE_FLAG_OPEN_REPARSE_POINT so
// leaf symlinks/reparse points are rejected on the handle itself, queries the kernel canonical
// final path via GetFinalPathNameByHandleW on that exact handle, and reads bounded bytes from it.

#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include "contained-file-read.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

static_assert(sizeof(wchar_t) == sizeof(char16_t), "Windows wchar_t must be UTF-16");

namespace {

constexpr size_t kMaxBatchPaths = 256;
constexpr uint32_t kMaxReadBytes = 16 * 1024 * 1024;
constexpr DWORD kInitialFinalPathChars = 1024;
constexpr DWORD kMaxFinalPathChars = 32768;

struct HandleGuard {
  HANDLE handle = INVALID_HANDLE_VALUE;
  explicit HandleGuard(HANDLE raw) : handle(raw) {}
  ~HandleGuard() {
    if (handle != INVALID_HANDLE_VALUE) {
      CloseHandle(handle);
    }
  }
  HandleGuard(const HandleGuard&) = delete;
  HandleGuard& operator=(const HandleGuard&) = delete;
};

struct VerifiedFileEntry {
  bool ok = false;
  std::wstring final_path;
  std::vector<uint8_t> data;
};

VerifiedFileEntry ReadOneVerifiedRegularFile(const std::u16string& path, uint32_t max_bytes) {
  if (path.empty() || path.find(u'\0') != std::u16string::npos) {
    return {};
  }
  HandleGuard guard(CreateFileW(
      reinterpret_cast<LPCWSTR>(path.c_str()),
      GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      nullptr,
      OPEN_EXISTING,
      FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN,
      nullptr));
  if (guard.handle == INVALID_HANDLE_VALUE) {
    return {};
  }
  if (GetFileType(guard.handle) != FILE_TYPE_DISK) {
    return {};
  }
  BY_HANDLE_FILE_INFORMATION file_info{};
  if (!GetFileInformationByHandle(guard.handle, &file_info)) {
    return {};
  }
  constexpr DWORD kBlockedAttributes =
      FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE;
  if ((file_info.dwFileAttributes & kBlockedAttributes) != 0) {
    return {};
  }

  std::vector<wchar_t> final_buf(kInitialFinalPathChars);
  DWORD final_len = GetFinalPathNameByHandleW(
      guard.handle,
      final_buf.data(),
      static_cast<DWORD>(final_buf.size()),
      FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (final_len == 0 || final_len > kMaxFinalPathChars) {
    return {};
  }
  if (final_len >= final_buf.size()) {
    final_buf.resize(static_cast<size_t>(final_len) + 1);
    final_len = GetFinalPathNameByHandleW(
        guard.handle,
        final_buf.data(),
        static_cast<DWORD>(final_buf.size()),
        FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (final_len == 0 || final_len >= final_buf.size()) {
      return {};
    }
  }

  std::vector<uint8_t> data;
  if (max_bytes > 0) {
    LARGE_INTEGER file_size{};
    uint32_t initial_size = max_bytes;
    if (GetFileSizeEx(guard.handle, &file_size) && file_size.QuadPart >= 0) {
      initial_size = static_cast<uint32_t>(
          std::min<uint64_t>(static_cast<uint64_t>(file_size.QuadPart), max_bytes));
    }
    data.resize(initial_size);
    uint32_t total_read = 0;
    while (total_read < max_bytes) {
      if (total_read == data.size()) {
        data.resize(max_bytes);
      }
      const DWORD to_read = static_cast<DWORD>(
          std::min<size_t>(data.size() - total_read, max_bytes - total_read));
      DWORD chunk_read = 0;
      if (!ReadFile(guard.handle, data.data() + total_read, to_read, &chunk_read, nullptr)) {
        return {};
      }
      if (chunk_read == 0) {
        break;
      }
      total_read += chunk_read;
    }
    data.resize(total_read);
  }

  return {true, std::wstring(final_buf.data(), final_len), std::move(data)};
}

class ReadVerifiedRegularFilesWorker : public Napi::AsyncWorker {
 public:
  ReadVerifiedRegularFilesWorker(Napi::Env env, std::vector<std::u16string> paths,
                                 uint32_t max_bytes)
      : Napi::AsyncWorker(env),
        deferred_(Napi::Promise::Deferred::New(env)),
        paths_(std::move(paths)),
        max_bytes_(max_bytes) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    results_.reserve(paths_.size());
    for (const auto& path : paths_) {
      results_.push_back(ReadOneVerifiedRegularFile(path, max_bytes_));
    }
  }

  void OnOK() override {
    auto env = Env();
    auto out = Napi::Array::New(env, results_.size());
    for (uint32_t index = 0; index < results_.size(); index++) {
      const auto& entry = results_[index];
      if (!entry.ok) {
        out.Set(index, env.Null());
        continue;
      }
      auto item = Napi::Object::New(env);
      item.Set("finalPath",
               Napi::String::New(env, reinterpret_cast<const char16_t*>(entry.final_path.data()),
                                 entry.final_path.size()));
      auto bytes = entry.data.empty()
                       ? Napi::Buffer<uint8_t>::New(env, 0)
                       : Napi::Buffer<uint8_t>::Copy(env, entry.data.data(), entry.data.size());
      item.Set("data", bytes);
      out.Set(index, item);
    }
    deferred_.Resolve(out);
  }

  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

 private:
  Napi::Promise::Deferred deferred_;
  std::vector<std::u16string> paths_;
  uint32_t max_bytes_;
  std::vector<VerifiedFileEntry> results_;
};

}  // namespace

Napi::Value ReadVerifiedRegularFilesAsync(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  if (info.Length() < 2 || !info[0].IsArray() || !info[1].IsNumber()) {
    Napi::TypeError::New(
        env, "readVerifiedRegularFilesAsync(paths: string[], maxBytes: number) takes an array and byte limit")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double raw_max = info[1].As<Napi::Number>().DoubleValue();
  if (!std::isfinite(raw_max) || raw_max < 0 || raw_max > kMaxReadBytes ||
      std::floor(raw_max) != raw_max) {
    Napi::RangeError::New(env, "maxBytes out of range").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const uint32_t max_bytes = static_cast<uint32_t>(raw_max);
  auto raw_paths = info[0].As<Napi::Array>();
  if (raw_paths.Length() > kMaxBatchPaths) {
    Napi::RangeError::New(env, "paths exceeds batch limit").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  std::vector<std::u16string> paths;
  paths.reserve(raw_paths.Length());
  for (uint32_t index = 0; index < raw_paths.Length(); index++) {
    auto value = raw_paths.Get(index);
    if (!value.IsString()) {
      Napi::TypeError::New(env, "paths must contain only strings").ThrowAsJavaScriptException();
      return env.Undefined();
    }
    paths.push_back(value.As<Napi::String>().Utf16Value());
  }
  auto* worker = new ReadVerifiedRegularFilesWorker(env, std::move(paths), max_bytes);
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
