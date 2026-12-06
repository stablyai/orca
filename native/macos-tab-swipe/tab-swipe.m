#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <math.h>
#include <node_api.h>
#include <string.h>

@interface OrcaTabSwipe : NSObject
@property(nonatomic, weak) NSView *view;
@property(nonatomic, strong) id monitor;
@property(nonatomic) napi_env env;
@property(nonatomic) napi_ref callbackRef;
@property(nonatomic) double horizontal;
@property(nonatomic) double vertical;
@property(nonatomic) BOOL tracking;
- (void)observeScroll:(NSEvent *)event;
- (void)windowWillClose:(NSNotification *)notification;
@end

static char tabSwipeKey;

static void clearNodeEnvironment(void *data) {
  OrcaTabSwipe *tracker = (__bridge OrcaTabSwipe *)data;
  tracker.env = NULL;
  tracker.callbackRef = NULL;
}

@implementation OrcaTabSwipe

- (void)dealloc {
  [[NSNotificationCenter defaultCenter] removeObserver:self];
  if (_monitor != nil) {
    [NSEvent removeMonitor:_monitor];
  }
  if (_env != NULL) {
    napi_remove_env_cleanup_hook(_env, clearNodeEnvironment, (__bridge void *)self);
    napi_delete_reference(_env, _callbackRef);
  }
}

- (void)windowWillClose:(NSNotification *)notification {
  if (self.monitor != nil) {
    [NSEvent removeMonitor:self.monitor];
    self.monitor = nil;
  }
}

- (void)emitDirection:(int32_t)direction {
  napi_handle_scope scope;
  if (self.env == NULL || napi_open_handle_scope(self.env, &scope) != napi_ok) {
    return;
  }
  napi_value callback;
  napi_value receiver;
  napi_value argument;
  if (napi_get_reference_value(self.env, self.callbackRef, &callback) == napi_ok &&
      napi_get_global(self.env, &receiver) == napi_ok &&
      napi_create_int32(self.env, direction, &argument) == napi_ok) {
    napi_make_callback(self.env, NULL, receiver, callback, 1, &argument, NULL);
  }
  napi_close_handle_scope(self.env, scope);
}

- (void)observeScroll:(NSEvent *)event {
  NSView *view = self.view;
  NSWindow *window = view.window;
  if (window == nil || !window.isKeyWindow || (event.window != nil && event.window != window) ||
      !event.hasPreciseScrollingDeltas || event.momentumPhase != NSEventPhaseNone) {
    return;
  }

  NSEventPhase phase = event.phase;
  if (phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) {
    self.tracking = NO;
    return;
  }
  if (phase & NSEventPhaseBegan) {
    self.horizontal = 0;
    self.vertical = 0;
    self.tracking = YES;
  }
  if (!self.tracking || !(phase & (NSEventPhaseBegan | NSEventPhaseChanged))) {
    return;
  }

  // Normalize to finger movement regardless of the system's natural-scrolling setting.
  self.horizontal += event.scrollingDeltaX * (event.isDirectionInvertedFromDevice ? 1 : -1);
  self.vertical += fabs(event.scrollingDeltaY);
  double distance = fabs(self.horizontal);
  if (self.vertical >= 20 && self.vertical >= distance) {
    self.tracking = NO;
    return;
  }
  if (distance >= 20 && distance >= 1.6 * self.vertical) {
    self.tracking = NO;
    [self emitDirection:self.horizontal > 0 ? 1 : -1];
  }
}

@end

static napi_value install(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void *bytes = NULL;
  size_t size = 0;
  napi_valuetype callbackType;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_buffer_info(env, argv[0], &bytes, &size) != napi_ok || size != sizeof(void *) ||
      napi_typeof(env, argv[1], &callbackType) != napi_ok || callbackType != napi_function) {
    napi_throw_type_error(env, NULL, "Expected an Electron native view handle and callback");
    return NULL;
  }

  void *pointer;
  memcpy(&pointer, bytes, sizeof(pointer));
  NSView *view = (__bridge NSView *)pointer;
  if (view.window == nil || objc_getAssociatedObject(view, &tabSwipeKey) != nil) {
    napi_throw_error(env, NULL, "Expected a native window view without an existing swipe monitor");
    return NULL;
  }

  OrcaTabSwipe *tracker = [OrcaTabSwipe new];
  napi_ref callbackRef;
  if (napi_create_reference(env, argv[1], 1, &callbackRef) != napi_ok) {
    napi_throw_error(env, NULL, "Could not retain the swipe callback");
    return NULL;
  }
  if (napi_add_env_cleanup_hook(env, clearNodeEnvironment, (__bridge void *)tracker) != napi_ok) {
    napi_delete_reference(env, callbackRef);
    napi_throw_error(env, NULL, "Could not register swipe cleanup");
    return NULL;
  }
  tracker.callbackRef = callbackRef;
  tracker.env = env;
  tracker.view = view;
  __weak OrcaTabSwipe *weakTracker = tracker;
  tracker.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
    handler:^NSEvent *(NSEvent *event) {
      [weakTracker observeScroll:event];
      return event;
    }];
  if (tracker.monitor == nil) {
    napi_throw_error(env, NULL, "Could not monitor the window's scroll events");
    return NULL;
  }
  [[NSNotificationCenter defaultCenter] addObserver:tracker selector:@selector(windowWillClose:)
    name:NSWindowWillCloseNotification object:view.window];
  objc_setAssociatedObject(view, &tabSwipeKey, tracker, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor property = {"install", NULL, install, NULL, NULL, NULL, napi_default, NULL};
  napi_define_properties(env, exports, 1, &property);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
