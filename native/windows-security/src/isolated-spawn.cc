// libuv spawns with bInheritHandles=TRUE and no handle list, so every inheritable handle in Orca
// reaches a long-lived child. This spawn lists exactly one NUL handle, used for all three stdio.
// Flags follow libuv's detached spawn, with CREATE_NO_WINDOW in place of DETACHED_PROCESS: a
// console-less holder makes Windows open a new, visible console for every console program it starts
// (System32's wsl.exe starts the WSL package's wsl.exe, which shows as an empty terminal window),
// while a windowless console is inherited. CREATE_BREAKAWAY_FROM_JOB: a holder must outlive a
// kill-on-close job Orca was launched into (an OpenSSH session's, a terminal's). A job that forbids
// breakaway fails that with ERROR_ACCESS_DENIED; the spawn then retries inside it and reports so.

#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif

#include "isolated-spawn.h"

#include <windows.h>

#include <atomic>
#include <string>
#include <vector>

namespace {

struct ExitWatch {
  HANDLE process = nullptr;
  std::atomic<HANDLE> wait{nullptr};
  std::atomic<bool> shuttingDown{false};
  std::atomic<bool> tsfnReleased{false};
  bool cleanupHookRegistered = false;
  Napi::ThreadSafeFunction onExit;
};

void OnEnvCleanup(void* arg);

// Runs on the JS thread once the ThreadSafeFunction has drained or aborted.
void FinalizeExitWatch(Napi::Env env, ExitWatch* watch, void* /*context*/) {
  if (watch->cleanupHookRegistered) {
    watch->cleanupHookRegistered = false;
    napi_remove_env_cleanup_hook(env, OnEnvCleanup, watch);
  }
  HANDLE wait = watch->wait.exchange(nullptr, std::memory_order_acq_rel);
  if (wait != nullptr) {
    // Non-blocking unregister: wait callback already completed or was canceled on env teardown.
    UnregisterWait(wait);
  }
  if (watch->process != nullptr) {
    CloseHandle(watch->process);
    watch->process = nullptr;
  }
  delete watch;
}

// Runs synchronously during env teardown before the JS thread exits.
void OnEnvCleanup(void* arg) {
  auto* watch = static_cast<ExitWatch*>(arg);
  watch->cleanupHookRegistered = false;
  watch->shuttingDown.store(true, std::memory_order_release);
  HANDLE wait = watch->wait.exchange(nullptr, std::memory_order_acq_rel);
  if (wait != nullptr) {
    // Blocking wait guarantees OnProcessExited is not executing before TSFN finalization frees watch.
    UnregisterWaitEx(wait, INVALID_HANDLE_VALUE);
  }
  if (!watch->tsfnReleased.exchange(true, std::memory_order_acq_rel)) {
    watch->onExit.Abort();
  }
}

// Runs on a wait thread once the process is signaled; hands the code to the JS thread.
void CALLBACK OnProcessExited(PVOID context, BOOLEAN /*timedOut*/) {
  auto* watch = static_cast<ExitWatch*>(context);
  if (watch->shuttingDown.load(std::memory_order_acquire)) {
    return;
  }
  DWORD code = 0;
  if (!GetExitCodeProcess(watch->process, &code)) {
    code = static_cast<DWORD>(-1);
  }
  watch->onExit.NonBlockingCall([code](Napi::Env env, Napi::Function callback) {
    if (env != nullptr && !callback.IsEmpty()) {
      callback.Call({Napi::Number::New(env, static_cast<double>(code))});
    }
  });
  if (!watch->tsfnReleased.exchange(true, std::memory_order_acq_rel)) {
    watch->onExit.Release();
  }
}

// Best-effort opt-out for an isolated child; older Windows builds may reject ProcessPowerThrottling.
void ClearExecutionSpeedThrottling(HANDLE process) {
  PROCESS_POWER_THROTTLING_STATE state = {};
  state.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
  state.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
  state.StateMask = 0;
  SetProcessInformation(process, ProcessPowerThrottling, &state, sizeof(state));
}

Napi::Value ThrowWin32(Napi::Env env, const char* syscall, DWORD code) {
  Napi::Error::New(env, std::string(syscall) + " failed with Win32 error " + std::to_string(code))
      .ThrowAsJavaScriptException();
  return env.Undefined();
}

// (file, commandLine, cwd, environmentBlock, onExit(code)) -> { pid, exitWatchError }
// The exit callback never keeps the event loop alive.
Napi::Value SpawnIsolated(const Napi::CallbackInfo& info, WORD showWindow) {
  auto env = info.Env();
  if (info.Length() < 5 || !info[0].IsString() || !info[1].IsString() || !info[2].IsString() ||
      !info[3].IsString() || !info[4].IsFunction()) {
    Napi::TypeError::New(
        env, "isolated spawn (file, commandLine, cwd, environmentBlock, onExit) expected")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  std::u16string file = info[0].As<Napi::String>().Utf16Value();
  std::u16string commandLine = info[1].As<Napi::String>().Utf16Value();
  std::u16string cwd = info[2].As<Napi::String>().Utf16Value();
  std::u16string environment = info[3].As<Napi::String>().Utf16Value();

  SECURITY_ATTRIBUTES inheritable{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  HANDLE nul = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           &inheritable, OPEN_EXISTING, 0, nullptr);
  if (nul == INVALID_HANDLE_VALUE) {
    return ThrowWin32(env, "CreateFileW", GetLastError());
  }
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  std::vector<unsigned char> storage(size);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
  if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size)) {
    DWORD error = GetLastError();
    CloseHandle(nul);
    return ThrowWin32(env, "InitializeProcThreadAttributeList", error);
  }
  if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &nul, sizeof(nul),
                                 nullptr, nullptr)) {
    DWORD error = GetLastError();
    DeleteProcThreadAttributeList(attributes);
    CloseHandle(nul);
    return ThrowWin32(env, "UpdateProcThreadAttribute", error);
  }
  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  startup.StartupInfo.wShowWindow = showWindow;
  startup.StartupInfo.hStdInput = nul;
  startup.StartupInfo.hStdOutput = nul;
  startup.StartupInfo.hStdError = nul;
  startup.lpAttributeList = attributes;
  PROCESS_INFORMATION created{};
  DWORD flags = CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP |
                EXTENDED_STARTUPINFO_PRESENT;
  // Only override an inherited IDLE class; otherwise preserve the caller's priority.
  if (GetPriorityClass(GetCurrentProcess()) == IDLE_PRIORITY_CLASS) {
    flags |= NORMAL_PRIORITY_CLASS;
  }
  DWORD error = ERROR_SUCCESS;
  auto create = [&](DWORD extra) {
    // CreateProcessW may write to the command line buffer, so each attempt gets a fresh copy.
    std::u16string line = commandLine;
    BOOL created_ok = CreateProcessW(
        reinterpret_cast<LPCWSTR>(file.c_str()), reinterpret_cast<LPWSTR>(line.data()), nullptr,
        nullptr, TRUE, flags | extra, environment.data(),
        cwd.empty() ? nullptr : reinterpret_cast<LPCWSTR>(cwd.c_str()), &startup.StartupInfo,
        &created);
    error = created_ok ? ERROR_SUCCESS : GetLastError();
    return created_ok;
  };
  BOOL ok = create(CREATE_BREAKAWAY_FROM_JOB);
  const bool breakawayDenied = !ok && error == ERROR_ACCESS_DENIED;
  if (breakawayDenied) {
    ok = create(0);
  }
  DeleteProcThreadAttributeList(attributes);
  CloseHandle(nul);
  if (!ok) {
    return ThrowWin32(env, "CreateProcessW", error);
  }
  ClearExecutionSpeedThrottling(created.hProcess);
  CloseHandle(created.hThread);

  auto result = Napi::Object::New(env);
  result.Set("pid", static_cast<double>(created.dwProcessId));
  result.Set("breakawayDenied", Napi::Boolean::New(env, breakawayDenied));
  auto* watch = new ExitWatch();
  watch->process = created.hProcess;
  watch->onExit = Napi::ThreadSafeFunction::New(env, info[4].As<Napi::Function>(),
                                                "orcaIsolatedSpawnExit", 0, 1,
                                                static_cast<void*>(nullptr), FinalizeExitWatch,
                                                watch);
  watch->onExit.Unref(env);
  HANDLE waitHandle = nullptr;
  if (!RegisterWaitForSingleObject(&waitHandle, created.hProcess, OnProcessExited, watch, INFINITE,
                                   WT_EXECUTEONLYONCE)) {
    // The child runs on; only its exit goes unobserved. FinalizeExitWatch releases handles.
    result.Set("exitWatchError", static_cast<double>(GetLastError()));
    if (!watch->tsfnReleased.exchange(true, std::memory_order_acq_rel)) {
      watch->onExit.Release();
    }
    return result;
  }
  watch->wait.store(waitHandle, std::memory_order_release);
  napi_add_env_cleanup_hook(env, OnEnvCleanup, watch);
  watch->cleanupHookRegistered = true;
  result.Set("exitWatchError", env.Null());
  return result;
}

}  // namespace

Napi::Value SpawnDetachedIsolated(const Napi::CallbackInfo& info) {
  return SpawnIsolated(info, SW_HIDE);
}

// SW_HIDE would replace a GUI app's first ShowWindow and keep its window hidden.
Napi::Value SpawnDetachedAppIsolated(const Napi::CallbackInfo& info) {
  return SpawnIsolated(info, SW_SHOWDEFAULT);
}

// The newest export: build probes read it to reject an addon built before breakaway.
Napi::Value IsolatedSpawnBreaksAwayFromJob(const Napi::CallbackInfo& info) {
  return Napi::Boolean::New(info.Env(), true);
}
