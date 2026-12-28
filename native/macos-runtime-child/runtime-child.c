#include <errno.h>
#include <node_api.h>
#include <signal.h>
#include <stdint.h>
#include <sys/wait.h>

static pid_t waitForChild(pid_t pid, int flags) {
  pid_t result;
  do {
    result = waitpid(pid, NULL, flags);
  } while (result == -1 && errno == EINTR);
  return result;
}

// Losing the worker closes its libuv process handle without reaping the child.
// Run on the owning worker during teardown, before main sees the worker exit.
// WNOHANG reaps a zombie and returns zero only for a still-live child.
static void reap(void *data) {
  pid_t pid = (pid_t)(intptr_t)data;
  if (waitForChild(pid, WNOHANG) == 0) {
    int sent = kill(pid, SIGKILL);
    waitForChild(pid, sent == 0 ? 0 : WNOHANG);
  }
}

static napi_value unwatch(napi_env env, napi_callback_info info) {
  void *data;
  napi_get_cb_info(env, info, NULL, NULL, NULL, &data);
  napi_remove_env_cleanup_hook(env, reap, data);
  return NULL;
}

static napi_value watch(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, cancel;
  int32_t pid;
  if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
      count != 1 || napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 1) {
    napi_throw_type_error(env, NULL, "Expected a child PID");
    return NULL;
  }
  void *data = (void *)(intptr_t)pid;
  if (napi_create_function(env, "unwatch", NAPI_AUTO_LENGTH, unwatch, data, &cancel) != napi_ok ||
      napi_add_env_cleanup_hook(env, reap, data) != napi_ok) {
    napi_throw_error(env, NULL, "Could not watch runtime child");
    return NULL;
  }
  return cancel;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "watch", NAPI_AUTO_LENGTH, watch, NULL, &fn);
  return fn;
}
