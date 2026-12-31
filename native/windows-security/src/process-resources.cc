// Memory, CPU time and start time of every process from one system snapshot. No process is opened,
// so other accounts' processes are covered too, and no child process is started.

#include <windows.h>
#include <winternl.h>

#include "process-resources.h"

#include <cstddef>
#include <cstdio>
#include <string>
#include <vector>

namespace {

// winternl.h hides the times and the parent PID behind Reserved fields.
struct ProcessEntry {
  ULONG NextEntryOffset;
  ULONG NumberOfThreads;
  LARGE_INTEGER WorkingSetPrivateSize;
  ULONG HardFaultCount;
  ULONG NumberOfThreadsHighWatermark;
  ULONGLONG CycleTime;
  LARGE_INTEGER CreateTime;
  LARGE_INTEGER UserTime;
  LARGE_INTEGER KernelTime;
  UNICODE_STRING ImageName;
  LONG BasePriority;
  HANDLE UniqueProcessId;
  HANDLE InheritedFromUniqueProcessId;
  ULONG HandleCount;
  ULONG SessionId;
  ULONG_PTR UniqueProcessKey;
  SIZE_T PeakVirtualSize;
  SIZE_T VirtualSize;
  ULONG PageFaultCount;
  SIZE_T PeakWorkingSetSize;
  SIZE_T WorkingSetSize;
  SIZE_T QuotaPeakPagedPoolUsage;
  SIZE_T QuotaPagedPoolUsage;
  SIZE_T QuotaPeakNonPagedPoolUsage;
  SIZE_T QuotaNonPagedPoolUsage;
  SIZE_T PagefileUsage;
};
#define ASSERT_SAME_OFFSET(field)                                                          \
  static_assert(offsetof(ProcessEntry, field) == offsetof(SYSTEM_PROCESS_INFORMATION, field), \
                "ProcessEntry must match SYSTEM_PROCESS_INFORMATION")
ASSERT_SAME_OFFSET(ImageName);
ASSERT_SAME_OFFSET(UniqueProcessId);
ASSERT_SAME_OFFSET(HandleCount);
ASSERT_SAME_OFFSET(WorkingSetSize);
ASSERT_SAME_OFFSET(PagefileUsage);
#undef ASSERT_SAME_OFFSET

class ProcessResourcesWorker : public Napi::AsyncWorker {
 public:
  explicit ProcessResourcesWorker(Napi::Env env)
      : Napi::AsyncWorker(env), deferred_(Napi::Promise::Deferred::New(env)) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    constexpr NTSTATUS kInfoLengthMismatch = static_cast<NTSTATUS>(0xC0000004L);
    ULONG size = 512 * 1024;
    NTSTATUS status = kInfoLengthMismatch;
    // Processes can start between the sizing call and the read, so leave room and retry.
    for (int attempt = 0; attempt < 4 && status == kInfoLengthMismatch; attempt++) {
      buffer_.resize(size / sizeof(ULONGLONG));
      ULONG needed = 0;
      status = NtQuerySystemInformation(SystemProcessInformation, buffer_.data(), size, &needed);
      size = (needed + 64 * 1024) & ~7u;
    }
    if (status < 0) {
      char failure[64];
      std::snprintf(failure, sizeof(failure), "NtQuerySystemInformation failed with 0x%08lx",
                    static_cast<unsigned long>(status));
      SetError(failure);
    }
  }

  void OnOK() override {
    auto env = Env();
    auto processes = Napi::Array::New(env);
    const auto* cursor = reinterpret_cast<const BYTE*>(buffer_.data());
    for (uint32_t index = 0;;) {
      const auto* entry = reinterpret_cast<const ProcessEntry*>(cursor);
      // PID 0 is the idle process, whose CPU time is unused capacity.
      if (entry->UniqueProcessId != nullptr) {
        processes.Set(index++, ToValue(env, *entry));
      }
      if (entry->NextEntryOffset == 0) {
        break;
      }
      cursor += entry->NextEntryOffset;
    }
    deferred_.Resolve(processes);
  }

  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

 private:
  static Napi::Object ToValue(Napi::Env env, const ProcessEntry& entry) {
    auto process = Napi::Object::New(env);
    process.Set("pid", static_cast<double>(reinterpret_cast<ULONG_PTR>(entry.UniqueProcessId)));
    process.Set("ppid", static_cast<double>(
                            reinterpret_cast<ULONG_PTR>(entry.InheritedFromUniqueProcessId)));
    process.Set("name", Napi::String::New(
                            env, reinterpret_cast<const char16_t*>(entry.ImageName.Buffer),
                            entry.ImageName.Length / sizeof(WCHAR)));
    process.Set("workingSetBytes", static_cast<double>(entry.WorkingSetSize));
    process.Set("pagefileBytes", static_cast<double>(entry.PagefileUsage));
    process.Set("cpuTicks", Napi::BigInt::New(env, static_cast<int64_t>(
                                                       entry.KernelTime.QuadPart +
                                                       entry.UserTime.QuadPart)));
    process.Set("startTicks",
                Napi::BigInt::New(env, static_cast<int64_t>(entry.CreateTime.QuadPart)));
    return process;
  }

  Napi::Promise::Deferred deferred_;
  // Entries hold 8-byte fields, so the buffer is aligned for them.
  std::vector<ULONGLONG> buffer_;
};

}  // namespace

Napi::Value ProcessResourcesAsync(const Napi::CallbackInfo& info) {
  auto* worker = new ProcessResourcesWorker(info.Env());
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
