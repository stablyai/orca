#import <AppKit/AppKit.h>
#import <CoreLocation/CoreLocation.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <node_api.h>
#include <stdatomic.h>

static char kStatusDisabled[] = "disabled";
static char kStatusNotDetermined[] = "not-determined";
static char kStatusRestricted[] = "restricted";
static char kStatusDenied[] = "denied";
static char kStatusGranted[] = "granted";

static const double kDefaultPromptTimeoutMs = 60000.0;
static const double kMaxPromptTimeoutMs = 300000.0;

@interface OrcaLocationAccessDelegate : NSObject <CLLocationManagerDelegate>
@end

static CLLocationManager *sharedManager = nil;
static OrcaLocationAccessDelegate *sharedDelegate = nil;
static napi_threadsafe_function activeTsfn = NULL;
static dispatch_source_t activeTimer = nil;
static uint64_t requestGeneration = 0;
static BOOL cleanupRegistered = NO;
static _Atomic BOOL cachedLocationServicesEnabled = YES;

static char *statusCStringForAuthStatus(CLAuthorizationStatus status) {
  switch (status) {
    case kCLAuthorizationStatusAuthorizedAlways:
      return kStatusGranted;
    case kCLAuthorizationStatusRestricted:
      return kStatusRestricted;
    case kCLAuthorizationStatusDenied:
      return kStatusDenied;
    case kCLAuthorizationStatusNotDetermined:
      return kStatusNotDetermined;
    default:
      return kStatusDenied;
  }
}

static dispatch_queue_t locationServicesRefreshQueue(void) {
  static dispatch_queue_t queue = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    dispatch_queue_attr_t attr =
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0);
    queue = dispatch_queue_create("com.stablyai.orca.location-access.refresh", attr);
  });
  return queue;
}

static void settleActiveRequest(char *status);

// Offload +[CLLocationManager locationServicesEnabled] on a serial queue to avoid main-thread
// locationd IPC hitches while preserving sample order.
static void refreshLocationServicesEnabledAsync(void) {
  dispatch_async(locationServicesRefreshQueue(), ^{
    BOOL enabled = [CLLocationManager locationServicesEnabled];
    atomic_store(&cachedLocationServicesEnabled, enabled);
    if (!enabled) {
      dispatch_async(dispatch_get_main_queue(), ^{
        if (activeTsfn != NULL && !atomic_load(&cachedLocationServicesEnabled)) {
          settleActiveRequest(kStatusDisabled);
        }
      });
    }
  });
}

static void ensureSharedManagerOnMainThread(void) {
  if (sharedManager == nil) {
    sharedDelegate = [[OrcaLocationAccessDelegate alloc] init];
    sharedManager = [[CLLocationManager alloc] init];
    sharedManager.delegate = sharedDelegate;
    refreshLocationServicesEnabledAsync();
  }
}

static char *currentStatusCString(void) {
  // CoreLocation requires an active run loop; avoid allocating CLLocationManager off-main-thread.
  if (!NSThread.isMainThread) {
    return kStatusNotDetermined;
  }
  ensureSharedManagerOnMainThread();
  if (!atomic_load(&cachedLocationServicesEnabled)) {
    return kStatusDisabled;
  }
  return statusCStringForAuthStatus(sharedManager.authorizationStatus);
}

// CoreLocation silently drops requestWhenInUseAuthorization without this Info.plist key.
static BOOL hasWhenInUseUsageDescription(void) {
  id value =
      [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSLocationWhenInUseUsageDescription"];
  return [value isKindOfClass:[NSString class]] && ((NSString *)value).length > 0;
}

// CoreLocation silently drops requestWhenInUseAuthorization when the app is not active.
static BOOL isAppCurrentlyActive(void) {
  return [NSRunningApplication currentApplication].isActive;
}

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

static void cancelActiveTimer(void) {
  if (activeTimer != nil) {
    dispatch_source_t timer = activeTimer;
    activeTimer = nil;
    dispatch_source_set_event_handler(timer, nil);
    dispatch_source_cancel(timer);
  }
}

static void settleActiveRequest(char *status) {
  cancelActiveTimer();
  napi_threadsafe_function tsfn = activeTsfn;
  activeTsfn = NULL;
  if (tsfn != NULL) {
    napi_call_threadsafe_function(tsfn, status, napi_tsfn_nonblocking);
    napi_release_threadsafe_function(tsfn, napi_tsfn_release);
  }
}

static void cleanup(void *arg) {
  (void)arg;
  requestGeneration++;
  cancelActiveTimer();
  if (sharedManager != nil) {
    sharedManager.delegate = nil;
    sharedManager = nil;
  }
  sharedDelegate = nil;
  if (activeTsfn != NULL) {
    napi_threadsafe_function tsfn = activeTsfn;
    activeTsfn = NULL;
    napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
  }
  cleanupRegistered = NO;
}

static void ensureCleanupHook(napi_env env) {
  if (!cleanupRegistered && NSThread.isMainThread) {
    if (napi_add_env_cleanup_hook(env, cleanup, NULL) == napi_ok) {
      cleanupRegistered = YES;
    }
  }
}

@implementation OrcaLocationAccessDelegate

- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
  refreshLocationServicesEnabledAsync();
  if (activeTsfn == NULL) {
    return;
  }
  CLAuthorizationStatus status = manager.authorizationStatus;
  // CoreLocation delivers an initial notDetermined callback when the delegate attaches.
  if (status == kCLAuthorizationStatusNotDetermined) {
    return;
  }
  settleActiveRequest(statusCStringForAuthStatus(status));
}

@end

static napi_value getAuthorizationStatus(napi_env env, napi_callback_info info) {
  (void)info;
  ensureCleanupHook(env);
  char *status = currentStatusCString();
  napi_value result;
  napi_create_string_utf8(env, status, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value requestWhenInUseAuthorization(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_value result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);

  napi_valuetype cbType = napi_undefined;
  if (argc < 1 || !NSThread.isMainThread || activeTsfn != NULL ||
      napi_typeof(env, argv[0], &cbType) != napi_ok || cbType != napi_function) {
    napi_get_boolean(env, false, &result);
    return result;
  }

  ensureCleanupHook(env);

  // Attach sharedManager and read current status before arming any TSFN or timer.
  char *current = currentStatusCString();
  if (current != kStatusNotDetermined) {
    napi_value undefined;
    napi_value arg;
    napi_get_undefined(env, &undefined);
    napi_create_string_utf8(env, current, NAPI_AUTO_LENGTH, &arg);
    napi_call_function(env, undefined, argv[0], 1, &arg, NULL);
    napi_get_boolean(env, true, &result);
    return result;
  }

  // Fail fast when macOS would silently drop the prompt instead of waiting for timeout.
  if (!hasWhenInUseUsageDescription() || !isAppCurrentlyActive()) {
    napi_get_boolean(env, false, &result);
    return result;
  }

  double timeoutMs = kDefaultPromptTimeoutMs;
  if (argc >= 2) {
    napi_valuetype timeoutType = napi_undefined;
    double parsed = 0.0;
    if (napi_typeof(env, argv[1], &timeoutType) == napi_ok && timeoutType == napi_number &&
        napi_get_value_double(env, argv[1], &parsed) == napi_ok && isfinite(parsed) &&
        parsed > 0.0) {
      timeoutMs = parsed > kMaxPromptTimeoutMs ? kMaxPromptTimeoutMs : parsed;
    }
  }

  napi_value name;
  if (napi_create_string_utf8(env, "locationAccessRequest", NAPI_AUTO_LENGTH, &name) != napi_ok) {
    napi_get_boolean(env, false, &result);
    return result;
  }
  napi_threadsafe_function tsfn = NULL;
  if (napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs,
                                      &tsfn) != napi_ok) {
    napi_get_boolean(env, false, &result);
    return result;
  }

  // Create the timer only after TSFN succeeds so a suspended dispatch source is never released.
  dispatch_source_t timer =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  if (timer == nil) {
    napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
    napi_get_boolean(env, false, &result);
    return result;
  }
  napi_unref_threadsafe_function(env, tsfn);

  uint64_t generation = ++requestGeneration;
  int64_t delayNs = (int64_t)(timeoutMs * (double)NSEC_PER_MSEC);
  dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW, delayNs), DISPATCH_TIME_FOREVER,
                            50 * NSEC_PER_MSEC);
  dispatch_source_set_event_handler(timer, ^{
    if (generation == requestGeneration && activeTimer != nil && activeTsfn != NULL) {
      settleActiveRequest(currentStatusCString());
    }
  });
  dispatch_resume(timer);
  activeTsfn = tsfn;
  activeTimer = timer;

  refreshLocationServicesEnabledAsync();
  [sharedManager requestWhenInUseAuthorization];
  napi_get_boolean(env, true, &result);
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value getStatusFn;
  napi_value requestFn;
  napi_create_function(env, "getAuthorizationStatus", NAPI_AUTO_LENGTH, getAuthorizationStatus,
                       NULL, &getStatusFn);
  napi_create_function(env, "requestWhenInUseAuthorization", NAPI_AUTO_LENGTH,
                       requestWhenInUseAuthorization, NULL, &requestFn);
  napi_set_named_property(env, exports, "getAuthorizationStatus", getStatusFn);
  napi_set_named_property(env, exports, "requestWhenInUseAuthorization", requestFn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
