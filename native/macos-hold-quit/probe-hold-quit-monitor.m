#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef void (*OrcaHoldQuitEventCallback)(const char *eventName, void *context);
typedef void (*OrcaHoldQuitCancelCallback)(void *context);

typedef enum {
  ORCA_HOLD_QUIT_WATCHING = 0,
  ORCA_HOLD_QUIT_RELEASED = 1,
  ORCA_HOLD_QUIT_UNAVAILABLE = 2,
} OrcaHoldQuitStartResult;

extern bool orcaHoldQuitInstall(void);
extern void orcaHoldQuitUninstall(void);
extern OrcaHoldQuitStartResult orcaHoldQuitStartWatch(unsigned short keyCode,
                                                      uint32_t durationMs,
                                                      OrcaHoldQuitEventCallback onEvent,
                                                      OrcaHoldQuitCancelCallback onCancel,
                                                      void *context,
                                                      int64_t *outId);
extern void orcaHoldQuitCancelWatch(int64_t watchId);

typedef struct {
  int eventCount;
  int cancelCount;
  char lastEvent[32];
} ProbeSink;

static void recordEvent(const char *eventName, void *context) {
  ProbeSink *sink = (ProbeSink *)context;
  sink->eventCount += 1;
  strncpy(sink->lastEvent, eventName, sizeof(sink->lastEvent) - 1);
  sink->lastEvent[sizeof(sink->lastEvent) - 1] = '\0';
}

static void recordCancel(void *context) {
  ProbeSink *sink = (ProbeSink *)context;
  sink->cancelCount += 1;
}

static NSEvent *makeKeyEvent(NSEventType type,
                             unsigned short keyCode,
                             NSEventModifierFlags flags,
                             BOOL isARepeat) {
  return [NSEvent keyEventWithType:type
                          location:NSZeroPoint
                     modifierFlags:flags
                         timestamp:0
                      windowNumber:0
                           context:nil
                        characters:@""
       charactersIgnoringModifiers:@""
                         isARepeat:isARepeat
                           keyCode:keyCode];
}

static NSEvent *makeFlagsChanged(NSEventModifierFlags flags) {
  return [NSEvent keyEventWithType:NSEventTypeFlagsChanged
                          location:NSZeroPoint
                     modifierFlags:flags
                         timestamp:0
                      windowNumber:0
                           context:nil
                        characters:@""
       charactersIgnoringModifiers:@""
                         isARepeat:NO
                           keyCode:55];
}

static void pumpRunLoop(NSTimeInterval seconds) {
  [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static int gAssertions = 0;

static void check(bool condition, const char *label) {
  if (!condition) {
    fprintf(stderr, "FAIL: %s\n", label);
    exit(1);
  }
  gAssertions += 1;
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

    bool listenAccess = CGPreflightListenEventAccess();
    bool axTrusted = AXIsProcessTrusted();
    printf("CGPreflightListenEventAccess=%s AXIsProcessTrusted=%s\n",
           listenAccess ? "true" : "false", axTrusted ? "true" : "false");

    // 1. Uninstalled monitor fails closed.
    ProbeSink sink = {0};
    int64_t watchId = 0;
    check(orcaHoldQuitStartWatch(12, 80, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_UNAVAILABLE,
          "uninstalled returns unavailable");

    // 2. Idempotent install + unbacked synthetic watch fails closed as released.
    check(orcaHoldQuitInstall(), "install succeeds");
    check(orcaHoldQuitInstall(), "re-install is idempotent");
    check(orcaHoldQuitStartWatch(12, 80, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_RELEASED,
          "unbacked startWatch returns released");

    // 3. Continuous hold with auto-repeats and Caps Lock completes once.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12,
                                  NSEventModifierFlagCommand | NSEventModifierFlagCapsLock, NO)];
    check(orcaHoldQuitStartWatch(12, 90, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "continuous hold starts watching");
    pumpRunLoop(0.03);
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12,
                                  NSEventModifierFlagCommand | NSEventModifierFlagCapsLock, YES)];
    pumpRunLoop(0.03);
    check(sink.eventCount == 0, "does not fire early");
    pumpRunLoop(0.08);
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "held") == 0,
          "continuous hold with Caps Lock and repeats emits held once");
    check(sink.cancelCount == 0, "completed hold does not invoke cancel callback");

    // 4. Releasing Q while Command remains held cancels immediately (survives AppKit Cmd+KeyUp drop).
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "Q-up scenario starts watching");
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyUp, 12, NSEventModifierFlagCommand, NO)];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "Command+Q keyUp releases immediately");
    pumpRunLoop(0.16);
    check(sink.eventCount == 1, "cancelled timer never emits held after Q-up");

    // 5. Releasing Command while Q remains held cancels immediately.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "Cmd-up scenario starts watching");
    [NSApp sendEvent:makeFlagsChanged(0)];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "Command release emits released");
    pumpRunLoop(0.16);
    check(sink.eventCount == 1, "cancelled timer never emits held after Cmd-up");

    // 6. Adding an extra modifier (Shift) mid-hold cancels immediately.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "extra modifier scenario starts watching");
    [NSApp sendEvent:makeFlagsChanged(NSEventModifierFlagCommand | NSEventModifierFlagShift)];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "adding Shift emits released");

    // 7. Pressing another key (Cmd+W, keyCode 13) mid-hold cancels immediately.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "other key scenario starts watching");
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 13, NSEventModifierFlagCommand, NO)];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "pressing another key emits released");

    // 8. Ultra-fast tap where keyUp arrives before startWatch fails closed synchronously.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyUp, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 80, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_RELEASED,
          "ultra-fast tap returns released synchronously");
    check(sink.eventCount == 0 && sink.cancelCount == 0,
          "synchronous released does not invoke callbacks");

    // 9. Non-QWERTY hardware keyCode (AZERTY KeyA = 0) works identically.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 0, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(0, 70, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "AZERTY keyCode 0 starts watching");
    pumpRunLoop(0.11);
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "held") == 0,
          "AZERTY keyCode 0 emits held");

    // 10. Resign active and native menu tracking cancel an active hold.
    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "resignActive scenario starts watching");
    [NSNotificationCenter.defaultCenter
        postNotificationName:NSApplicationDidResignActiveNotification
                      object:NSApp];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "resignActive emits released");

    sink = (ProbeSink){0};
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "menu tracking scenario starts watching");
    [NSNotificationCenter.defaultCenter postNotificationName:NSMenuDidBeginTrackingNotification
                                                      object:nil];
    check(sink.eventCount == 1 && strcmp(sink.lastEvent, "released") == 0,
          "menu tracking emits released");

    // 11. Stale cancelWatch(oldId) does not cancel a newer watch generation.
    ProbeSink firstSink = {0};
    ProbeSink secondSink = {0};
    int64_t firstId = 0;
    int64_t secondId = 0;
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 120, recordEvent, recordCancel, &firstSink, &firstId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "first watch starts");
    orcaHoldQuitCancelWatch(firstId);
    check(firstSink.cancelCount == 1 && firstSink.eventCount == 0,
          "explicit cancel invokes cancel callback without terminal event");
    [NSApp sendEvent:makeKeyEvent(NSEventTypeKeyDown, 12, NSEventModifierFlagCommand, NO)];
    check(orcaHoldQuitStartWatch(12, 70, recordEvent, recordCancel, &secondSink, &secondId) ==
              ORCA_HOLD_QUIT_WATCHING,
          "second watch starts");
    orcaHoldQuitCancelWatch(firstId);
    pumpRunLoop(0.11);
    check(secondSink.eventCount == 1 && strcmp(secondSink.lastEvent, "held") == 0,
          "stale cancelWatch does not cancel newer generation");

    // 12. Uninstall clears monitor and fails closed.
    orcaHoldQuitUninstall();
    sink = (ProbeSink){0};
    check(orcaHoldQuitStartWatch(12, 70, recordEvent, recordCancel, &sink, &watchId) ==
              ORCA_HOLD_QUIT_UNAVAILABLE,
          "uninstalled after active session returns unavailable");

    printf("%d assertions passed\n", gAssertions);
  }
  return 0;
}
