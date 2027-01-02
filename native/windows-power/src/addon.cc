#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif

#include <napi.h>
#include <windows.h>

#include <powrprof.h>

#include <cstdint>
#include <string>

namespace {

struct ProcessPerformanceOutcome {
  bool throttling_disabled = false;
  bool priority_raised = false;
};

using SetProcessInformationFn = BOOL(WINAPI*)(HANDLE, PROCESS_INFORMATION_CLASS, LPVOID, DWORD);

SetProcessInformationFn ResolveSetProcessInformation() {
  static const SetProcessInformationFn set_process_information = []() -> SetProcessInformationFn {
    HMODULE kernel32 = GetModuleHandleW(L"kernel32.dll");
    if (kernel32 == nullptr) {
      return nullptr;
    }
    return reinterpret_cast<SetProcessInformationFn>(
        GetProcAddress(kernel32, "SetProcessInformation"));
  }();
  return set_process_information;
}

// ECOQoS is opt-in by default for hidden/background processes; clearing execution-speed
// throttling and raising an inherited idle class keeps runtime and agent children at full speed.
ProcessPerformanceOutcome ApplyProcessPerformanceOptOut(HANDLE process) {
  ProcessPerformanceOutcome outcome;
  const auto set_process_information = ResolveSetProcessInformation();
  if (set_process_information != nullptr) {
    PROCESS_POWER_THROTTLING_STATE state = {};
    state.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
    state.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
    state.StateMask = 0;
    // Older Windows builds without ProcessPowerThrottling reject this; leave the process unchanged.
    outcome.throttling_disabled =
        set_process_information(process, ProcessPowerThrottling, &state, sizeof(state)) != FALSE;
  }
  if (GetPriorityClass(process) == IDLE_PRIORITY_CLASS &&
      SetPriorityClass(process, NORMAL_PRIORITY_CLASS) != FALSE) {
    outcome.priority_raised = true;
  }
  return outcome;
}

Napi::Value PerformanceOutcomeValue(Napi::Env env, const ProcessPerformanceOutcome& outcome) {
  auto result = Napi::Object::New(env);
  result.Set("throttlingDisabled", Napi::Boolean::New(env, outcome.throttling_disabled));
  result.Set("priorityRaised", Napi::Boolean::New(env, outcome.priority_raised));
  return result;
}

struct PowerRequestType {
  std::uint32_t bit;
  POWER_REQUEST_TYPE type;
  const char* setFailure;
};

// Bits match POWER_REQUEST_* in index.js.
constexpr PowerRequestType kRequestTypes[] = {
    {1, PowerRequestSystemRequired, "PowerSetRequest(SystemRequired)"},
    {2, PowerRequestDisplayRequired, "PowerSetRequest(DisplayRequired)"},
    {4, PowerRequestExecutionRequired, "PowerSetRequest(ExecutionRequired)"},
};

struct PowerRequest {
  HANDLE handle = nullptr;
  std::uint32_t types = 0;
};

void Release(PowerRequest* request) {
  if (!request->handle) {
    return;
  }
  for (const auto& entry : kRequestTypes) {
    if (request->types & entry.bit) {
      PowerClearRequest(request->handle, entry.type);
    }
  }
  CloseHandle(request->handle);
  request->handle = nullptr;
  request->types = 0;
}

Napi::Value ThrowWin32(Napi::Env env, const char* call, DWORD code) {
  Napi::Error::New(env, std::string(call) + " failed (" + std::to_string(code) + ")")
      .ThrowAsJavaScriptException();
  return env.Undefined();
}

Napi::Value AcquirePowerRequest(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  if (info.Length() < 2 || !info[0].IsString() || !info[1].IsNumber()) {
    Napi::TypeError::New(env, "acquirePowerRequest(reason: string, types: number)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  std::u16string reason = info[0].As<Napi::String>().Utf16Value();
  const auto types = info[1].As<Napi::Number>().Uint32Value();

  REASON_CONTEXT context = {};
  context.Version = POWER_REQUEST_CONTEXT_VERSION;
  context.Flags = POWER_REQUEST_CONTEXT_SIMPLE_STRING;
  context.Reason.SimpleReasonString = reinterpret_cast<LPWSTR>(reason.data());

  auto* request = new PowerRequest();
  const HANDLE handle = PowerCreateRequest(&context);
  if (handle == nullptr || handle == INVALID_HANDLE_VALUE) {
    const DWORD code = GetLastError();
    delete request;
    return ThrowWin32(env, "PowerCreateRequest", code);
  }
  request->handle = handle;

  for (const auto& entry : kRequestTypes) {
    if (!(types & entry.bit)) {
      continue;
    }
    if (!PowerSetRequest(handle, entry.type)) {
      const DWORD code = GetLastError();
      Release(request);
      delete request;
      return ThrowWin32(env, entry.setFailure, code);
    }
    request->types |= entry.bit;
  }

  // The finalizer releases a request whose owner was collected without releasing it.
  return Napi::External<PowerRequest>::New(env, request, [](Napi::Env, PowerRequest* held) {
    Release(held);
    delete held;
  });
}

Napi::Value ReleasePowerRequest(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  if (info.Length() < 1 || !info[0].IsExternal()) {
    Napi::TypeError::New(env, "releasePowerRequest(request)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  Release(info[0].As<Napi::External<PowerRequest>>().Data());
  return env.Undefined();
}

Napi::Value IsModernStandbyCapable(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  SYSTEM_POWER_CAPABILITIES capabilities = {};
  if (!GetPwrCapabilities(&capabilities)) {
    return env.Null();
  }
  return Napi::Boolean::New(env, capabilities.AoAc != FALSE);
}

Napi::Value OptOutOfPowerThrottling(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  return PerformanceOutcomeValue(env, ApplyProcessPerformanceOptOut(GetCurrentProcess()));
}

Napi::Value OptOutOfPowerThrottlingForProcess(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  if (info.Length() < 1 || !info[0].IsNumber()) {
    Napi::TypeError::New(env, "optOutOfPowerThrottlingForProcess(pid: number)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double raw_pid = info[0].As<Napi::Number>().DoubleValue();
  if (!(raw_pid >= 1) || raw_pid > 0xFFFFFFFF || raw_pid != static_cast<DWORD>(raw_pid)) {
    Napi::RangeError::New(env, "pid must be a positive 32-bit process id")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  HANDLE process = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, FALSE,
                               static_cast<DWORD>(raw_pid));
  if (process == nullptr) {
    // The child exited or is protected; callers treat this as a best-effort no-op.
    return PerformanceOutcomeValue(env, ProcessPerformanceOutcome{});
  }
  const ProcessPerformanceOutcome outcome = ApplyProcessPerformanceOptOut(process);
  CloseHandle(process);
  return PerformanceOutcomeValue(env, outcome);
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("acquirePowerRequest", Napi::Function::New(env, AcquirePowerRequest));
  exports.Set("releasePowerRequest", Napi::Function::New(env, ReleasePowerRequest));
  exports.Set("isModernStandbyCapable", Napi::Function::New(env, IsModernStandbyCapable));
  exports.Set("optOutOfPowerThrottling", Napi::Function::New(env, OptOutOfPowerThrottling));
  exports.Set("optOutOfPowerThrottlingForProcess",
              Napi::Function::New(env, OptOutOfPowerThrottlingForProcess));
  return exports;
}

NODE_API_MODULE(orca_windows_power, Init)
