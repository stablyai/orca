#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <stdint.h>

#ifndef ORCA_HOLD_QUIT_STANDALONE_PROBE
#include <node_api.h>
#endif

typedef void (*OrcaHoldQuitEventCallback)(const char *eventName, void *context);
typedef void (*OrcaHoldQuitCancelCallback)(void *context);

typedef enum {
  ORCA_HOLD_QUIT_WATCHING = 0,
  ORCA_HOLD_QUIT_RELEASED = 1,
  ORCA_HOLD_QUIT_UNAVAILABLE = 2,
} OrcaHoldQuitStartResult;

// Caps Lock, Fn, and NumericPad are intentionally excluded so they do not break Command+Q holds.
static const NSEventModifierFlags kShortcutModifiers =
    NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagControl |
    NSEventModifierFlagOption;

static const char kEventHeld[] = "held";
static const char kEventReleased[] = "released";

static id gEventMonitor = nil;
static id gResignObserver = nil;
static id gMenuObserver = nil;

static bool gLastDownValid = false;
static unsigned short gLastDownKeyCode = 0;
static bool gLastDownStillHeld = false;

static bool gWatching = false;
static unsigned short gWatchKeyCode = 0;
static int64_t gWatchGeneration = 0;
static dispatch_source_t gHoldTimer = nil;
static OrcaHoldQuitEventCallback gEventCallback = NULL;
static OrcaHoldQuitCancelCallback gCancelCallback = NULL;
static void *gCallbackContext = NULL;

static void finishWatch(const char *terminalEvent) {
  if (gHoldTimer != nil) {
    dispatch_source_cancel(gHoldTimer);
    gHoldTimer = nil;
  }
  gWatching = false;
  gWatchKeyCode = 0;

  OrcaHoldQuitEventCallback onEvent = gEventCallback;
  OrcaHoldQuitCancelCallback onCancel = gCancelCallback;
  void *context = gCallbackContext;
  gEventCallback = NULL;
  gCancelCallback = NULL;
  gCallbackContext = NULL;

  if (terminalEvent != NULL) {
    if (onEvent != NULL) {
      onEvent(terminalEvent, context);
    }
  } else if (onCancel != NULL) {
    onCancel(context);
  }
}

static void handleFocusOrMenuInterruption(void) {
  gLastDownValid = false;
  gLastDownStillHeld = false;
  if (gWatching) {
    finishWatch(kEventReleased);
  }
}

static void handleLocalEvent(NSEvent *event) {
  NSEventModifierFlags mods = event.modifierFlags & kShortcutModifiers;
  bool onlyCommand = (mods == NSEventModifierFlagCommand);

  switch (event.type) {
    case NSEventTypeKeyDown: {
      if (gWatching) {
        if (event.keyCode == gWatchKeyCode && event.isARepeat && onlyCommand) {
          return;
        }
        if (!event.isARepeat && onlyCommand) {
          gLastDownValid = true;
          gLastDownKeyCode = event.keyCode;
          gLastDownStillHeld = true;
        } else {
          gLastDownValid = false;
          gLastDownStillHeld = false;
        }
        finishWatch(kEventReleased);
        return;
      }
      if (!event.isARepeat) {
        if (onlyCommand) {
          gLastDownValid = true;
          gLastDownKeyCode = event.keyCode;
          gLastDownStillHeld = true;
        } else {
          gLastDownValid = false;
          gLastDownStillHeld = false;
        }
      } else if (!onlyCommand && gLastDownValid && event.keyCode == gLastDownKeyCode) {
        gLastDownStillHeld = false;
      }
      return;
    }
    case NSEventTypeKeyUp: {
      if (gLastDownValid && event.keyCode == gLastDownKeyCode) {
        gLastDownStillHeld = false;
      }
      if (gWatching && event.keyCode == gWatchKeyCode) {
        finishWatch(kEventReleased);
      }
      return;
    }
    case NSEventTypeFlagsChanged: {
      if (!onlyCommand) {
        gLastDownStillHeld = false;
        if (gWatching) {
          finishWatch(kEventReleased);
        }
      }
      return;
    }
    default:
      return;
  }
}

bool orcaHoldQuitInstall(void) {
  if (!NSThread.isMainThread) {
    return false;
  }
  if (gEventMonitor != nil) {
    return true;
  }
  // Runs before -[NSApplication sendEvent:] drops Command-modified keyUp or Chromium suppresses it.
  NSEventMask mask = NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged;
  gEventMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask
                                                        handler:^NSEvent *(NSEvent *event) {
                                                          handleLocalEvent(event);
                                                          return event;
                                                        }];
  if (gEventMonitor == nil) {
    return false;
  }
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  gResignObserver = [center addObserverForName:NSApplicationDidResignActiveNotification
                                        object:nil
                                         queue:nil
                                    usingBlock:^(__unused NSNotification *note) {
                                      handleFocusOrMenuInterruption();
                                    }];
  gMenuObserver = [center addObserverForName:NSMenuDidBeginTrackingNotification
                                      object:nil
                                       queue:nil
                                  usingBlock:^(__unused NSNotification *note) {
                                    handleFocusOrMenuInterruption();
                                  }];
  return true;
}

void orcaHoldQuitUninstall(void) {
  finishWatch(NULL);
  gLastDownValid = false;
  gLastDownKeyCode = 0;
  gLastDownStillHeld = false;
  if (gEventMonitor != nil) {
    [NSEvent removeMonitor:gEventMonitor];
    gEventMonitor = nil;
  }
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  if (gResignObserver != nil) {
    [center removeObserver:gResignObserver];
    gResignObserver = nil;
  }
  if (gMenuObserver != nil) {
    [center removeObserver:gMenuObserver];
    gMenuObserver = nil;
  }
}

OrcaHoldQuitStartResult orcaHoldQuitStartWatch(unsigned short keyCode,
                                               uint32_t durationMs,
                                               OrcaHoldQuitEventCallback onEvent,
                                               OrcaHoldQuitCancelCallback onCancel,
                                               void *context,
                                               int64_t *outId) {
  if (gEventMonitor == nil || !NSThread.isMainThread || durationMs == 0) {
    return ORCA_HOLD_QUIT_UNAVAILABLE;
  }
  finishWatch(NULL);
  if (!gLastDownValid || !gLastDownStillHeld || gLastDownKeyCode != keyCode) {
    return ORCA_HOLD_QUIT_RELEASED;
  }

  gWatchGeneration += 1;
  int64_t expectedGeneration = gWatchGeneration;
  gWatching = true;
  gWatchKeyCode = keyCode;
  gEventCallback = onEvent;
  gCancelCallback = onCancel;
  gCallbackContext = context;

  dispatch_source_t timer =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  if (timer == nil) {
    gWatching = false;
    gWatchKeyCode = 0;
    gEventCallback = NULL;
    gCancelCallback = NULL;
    gCallbackContext = NULL;
    return ORCA_HOLD_QUIT_UNAVAILABLE;
  }
  gHoldTimer = timer;
  uint64_t delayNs = (uint64_t)durationMs * NSEC_PER_MSEC;
  dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)delayNs),
                            DISPATCH_TIME_FOREVER, 1 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(timer, ^{
    if (gWatching && gWatchGeneration == expectedGeneration) {
      finishWatch(kEventHeld);
    }
  });
  dispatch_resume(timer);

  if (outId != NULL) {
    *outId = expectedGeneration;
  }
  return ORCA_HOLD_QUIT_WATCHING;
}

void orcaHoldQuitCancelWatch(int64_t watchId) {
  if (gWatching && gWatchGeneration == watchId) {
    finishWatch(NULL);
  }
}

#ifndef ORCA_HOLD_QUIT_STANDALONE_PROBE

static bool gCleanupHookRegistered = false;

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

static void emitViaTsfn(const char *eventName, void *context) {
  napi_threadsafe_function tsfn = (napi_threadsafe_function)context;
  if (tsfn == NULL) {
    return;
  }
  napi_call_threadsafe_function(tsfn, (void *)eventName, napi_tsfn_nonblocking);
  napi_release_threadsafe_function(tsfn, napi_tsfn_release);
}

static void abortTsfn(void *context) {
  napi_threadsafe_function tsfn = (napi_threadsafe_function)context;
  if (tsfn == NULL) {
    return;
  }
  napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
}

static void cleanup(void *arg) {
  (void)arg;
  gCleanupHookRegistered = false;
  orcaHoldQuitUninstall();
}

static napi_value createStateResult(napi_env env, const char *state, bool hasId, int64_t watchId) {
  napi_value obj;
  napi_value stateValue;
  napi_create_object(env, &obj);
  napi_create_string_utf8(env, state, NAPI_AUTO_LENGTH, &stateValue);
  napi_set_named_property(env, obj, "state", stateValue);
  if (hasId) {
    napi_value idValue;
    napi_create_int64(env, watchId, &idValue);
    napi_set_named_property(env, obj, "id", idValue);
  }
  return obj;
}

static napi_value napiInstall(napi_env env, napi_callback_info info) {
  (void)info;
  bool ok = orcaHoldQuitInstall();
  if (ok && !gCleanupHookRegistered) {
    if (napi_add_env_cleanup_hook(env, cleanup, NULL) == napi_ok) {
      gCleanupHookRegistered = true;
    }
  }
  napi_value result;
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value napiUninstall(napi_env env, napi_callback_info info) {
  (void)info;
  orcaHoldQuitUninstall();
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value napiStartWatch(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 3) {
    return createStateResult(env, "unavailable", false, 0);
  }

  napi_valuetype keyCodeType = napi_undefined;
  napi_valuetype durationType = napi_undefined;
  napi_valuetype callbackType = napi_undefined;
  if (napi_typeof(env, argv[0], &keyCodeType) != napi_ok || keyCodeType != napi_number ||
      napi_typeof(env, argv[1], &durationType) != napi_ok || durationType != napi_number ||
      napi_typeof(env, argv[2], &callbackType) != napi_ok || callbackType != napi_function) {
    return createStateResult(env, "unavailable", false, 0);
  }

  int32_t rawKeyCode = -1;
  int32_t rawDurationMs = 0;
  if (napi_get_value_int32(env, argv[0], &rawKeyCode) != napi_ok || rawKeyCode < 0 ||
      rawKeyCode > UINT16_MAX ||
      napi_get_value_int32(env, argv[1], &rawDurationMs) != napi_ok || rawDurationMs <= 0) {
    return createStateResult(env, "unavailable", false, 0);
  }

  napi_value name;
  napi_create_string_utf8(env, "holdQuitMonitor", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, argv[2], NULL, name, 0, 1, NULL, NULL, NULL, callJs,
                                      &tsfn) != napi_ok) {
    return createStateResult(env, "unavailable", false, 0);
  }
  napi_unref_threadsafe_function(env, tsfn);

  int64_t watchId = 0;
  OrcaHoldQuitStartResult result = orcaHoldQuitStartWatch(
      (unsigned short)rawKeyCode, (uint32_t)rawDurationMs, emitViaTsfn, abortTsfn, tsfn, &watchId);
  if (result == ORCA_HOLD_QUIT_WATCHING) {
    return createStateResult(env, "watching", true, watchId);
  }

  napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
  if (result == ORCA_HOLD_QUIT_RELEASED) {
    return createStateResult(env, "released", false, 0);
  }
  return createStateResult(env, "unavailable", false, 0);
}

static napi_value napiCancelWatch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_valuetype idType = napi_undefined;
  int64_t watchId = 0;
  if (argc == 1 && napi_typeof(env, argv[0], &idType) == napi_ok && idType == napi_number &&
      napi_get_value_int64(env, argv[0], &watchId) == napi_ok) {
    orcaHoldQuitCancelWatch(watchId);
  }
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "install", NAPI_AUTO_LENGTH, napiInstall, NULL, &fn);
  napi_set_named_property(env, exports, "install", fn);
  napi_create_function(env, "uninstall", NAPI_AUTO_LENGTH, napiUninstall, NULL, &fn);
  napi_set_named_property(env, exports, "uninstall", fn);
  napi_create_function(env, "startWatch", NAPI_AUTO_LENGTH, napiStartWatch, NULL, &fn);
  napi_set_named_property(env, exports, "startWatch", fn);
  napi_create_function(env, "cancelWatch", NAPI_AUTO_LENGTH, napiCancelWatch, NULL, &fn);
  napi_set_named_property(env, exports, "cancelWatch", fn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)

#endif
