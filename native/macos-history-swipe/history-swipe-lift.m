#import <AppKit/AppKit.h>
#include <node_api.h>

static napi_threadsafe_function liftCallback;
static id monitor;
static char phaseBegin[] = "begin";
static char phaseLift[] = "lift";
static char phaseCancel[] = "cancel";

static void callJs(napi_env env, napi_value jsCallback, void *context, void *data) {
  (void)context;
  if (env == NULL || jsCallback == NULL || data == NULL) {
    return;
  }
  napi_value undefined;
  napi_value arg;
  napi_get_undefined(env, &undefined);
  napi_create_string_utf8(env, (const char *)data, NAPI_AUTO_LENGTH, &arg);
  napi_call_function(env, undefined, jsCallback, 1, &arg, NULL);
}

static void cleanup(void *arg) {
  (void)arg;
  if (monitor != nil) {
    [NSEvent removeMonitor:monitor];
    monitor = nil;
  }
  if (liftCallback != NULL) {
    napi_release_threadsafe_function(liftCallback, napi_tsfn_abort);
    liftCallback = NULL;
  }
}

// Chromium hides scroll phases from Electron, and holds or drops the lift until momentum ends.
static napi_value start(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_valuetype argType = napi_undefined;
  if (monitor == nil && argc == 1 && NSThread.isMainThread &&
      napi_typeof(env, argv[0], &argType) == napi_ok && argType == napi_function) {
    napi_value name;
    napi_create_string_utf8(env, "historySwipeLift", NAPI_AUTO_LENGTH, &name);
    if (napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs,
                                        &liftCallback) == napi_ok) {
      napi_unref_threadsafe_function(env, liftCallback);
      monitor = [NSEvent
          addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
                                       handler:^NSEvent *(NSEvent *event) {
                                         if (liftCallback != NULL) {
                                           char *phase = NULL;
                                           if (event.phase == NSEventPhaseCancelled) {
                                             phase = phaseCancel;
                                           } else if (event.phase == NSEventPhaseEnded ||
                                                      event.momentumPhase == NSEventPhaseBegan) {
                                             phase = phaseLift;
                                           } else if (event.phase == NSEventPhaseBegan) {
                                             phase = phaseBegin;
                                           }
                                           if (phase != NULL) {
                                             napi_call_threadsafe_function(liftCallback, phase,
                                                                           napi_tsfn_nonblocking);
                                           }
                                         }
                                         return event;
                                       }];
      if (monitor != nil) {
        napi_add_env_cleanup_hook(env, cleanup, NULL);
      } else {
        napi_release_threadsafe_function(liftCallback, napi_tsfn_abort);
        liftCallback = NULL;
      }
    }
  }
  napi_get_boolean(env, monitor != nil, &result);
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value function;
  napi_create_function(env, "start", NAPI_AUTO_LENGTH, start, NULL, &function);
  napi_set_named_property(env, exports, "start", function);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
