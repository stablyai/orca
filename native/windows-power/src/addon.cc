#include <napi.h>
#include <windows.h>

#include <powrprof.h>

#include <cstdint>
#include <string>

namespace {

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

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("acquirePowerRequest", Napi::Function::New(env, AcquirePowerRequest));
  exports.Set("releasePowerRequest", Napi::Function::New(env, ReleasePowerRequest));
  exports.Set("isModernStandbyCapable", Napi::Function::New(env, IsModernStandbyCapable));
  return exports;
}

NODE_API_MODULE(topo_windows_power, Init)
