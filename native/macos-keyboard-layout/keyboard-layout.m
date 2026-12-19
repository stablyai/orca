#import <Carbon/Carbon.h>
#import <Foundation/Foundation.h>
#include <node_api.h>
#include <stdbool.h>
#define MAX_TRANSLATED_CHARS 8

typedef struct {
  const char *code;
  UInt16 keyCode;
} DomKeyCode;

static const DomKeyCode DOM_KEY_CODES[] = {
    {"KeyA", 0},         {"KeyS", 1},          {"KeyD", 2},          {"KeyF", 3},
    {"KeyH", 4},         {"KeyG", 5},          {"KeyZ", 6},          {"KeyX", 7},
    {"KeyC", 8},         {"KeyV", 9},          {"KeyB", 11},         {"KeyQ", 12},
    {"KeyW", 13},        {"KeyE", 14},         {"KeyR", 15},         {"KeyY", 16},
    {"KeyT", 17},        {"Digit1", 18},       {"Digit2", 19},       {"Digit3", 20},
    {"Digit4", 21},      {"Digit6", 22},       {"Digit5", 23},       {"Equal", 24},
    {"Digit9", 25},      {"Digit7", 26},       {"Minus", 27},        {"Digit8", 28},
    {"Digit0", 29},      {"BracketRight", 30}, {"KeyO", 31},         {"KeyU", 32},
    {"BracketLeft", 33}, {"KeyI", 34},         {"KeyP", 35},         {"KeyL", 37},
    {"KeyJ", 38},        {"Quote", 39},        {"KeyK", 40},         {"Semicolon", 41},
    {"Backslash", 42},   {"Comma", 43},        {"Slash", 44},        {"KeyN", 45},
    {"KeyM", 46},        {"Period", 47},       {"Space", 49},        {"Backquote", 50},
    {"IntlBackslash", 10}, {"IntlYen", 93},    {"IntlRo", 94}
};

static NSString *sourceId(TISInputSourceRef source) {
  if (!source) return nil;
  void *value = TISGetInputSourceProperty(source, kTISPropertyInputSourceID);
  return value && CFGetTypeID(value) == CFStringGetTypeID() ? (__bridge NSString *)value : nil;
}

static void readSources(NSString *__strong *inputId, NSString *__strong *layoutId,
                        NSData *__strong *layoutData) {
  TISInputSourceRef input = TISCopyCurrentKeyboardInputSource();
  TISInputSourceRef layout = TISCopyCurrentKeyboardLayoutInputSource();
  *inputId = sourceId(input);
  *layoutId = sourceId(layout);
  if (layout && layoutData) {
    void *value = TISGetInputSourceProperty(layout, kTISPropertyUnicodeKeyLayoutData);
    if (value && CFGetTypeID(value) == CFDataGetTypeID()) {
      *layoutData = (__bridge NSData *)value;
    }
  }
  if (layout) CFRelease(layout);
  if (input) CFRelease(input);
}

static bool sameId(NSString *first, NSString *second) {
  return first == second || [first isEqualToString:second];
}

static bool setSourceId(napi_env env, napi_value snapshot, const char *name, NSString *source) {
  napi_value value;
  napi_status status = source ? napi_create_string_utf8(env, source.UTF8String, NAPI_AUTO_LENGTH, &value)
                              : napi_get_null(env, &value);
  return status == napi_ok && napi_set_named_property(env, snapshot, name, value) == napi_ok;
}

static bool setCharacter(napi_env env, napi_value entry, const char *name,
                         const UCKeyboardLayout *layout, UInt16 code, UInt32 modifiers,
                         UInt32 keyboardType) {
  UInt32 deadKeyState = 0;
  UniCharCount length = 0;
  UniChar chars[MAX_TRANSLATED_CHARS];
  OSStatus status = UCKeyTranslate(layout, code, kUCKeyActionDown, modifiers, keyboardType,
                                   kUCKeyTranslateNoDeadKeysMask, &deadKeyState,
                                   MAX_TRANSLATED_CHARS, &length, chars);
  napi_value value;
  if (status == noErr && length > 0 && length <= MAX_TRANSLATED_CHARS) {
    if (napi_create_string_utf16(env, (const char16_t *)chars, length, &value) != napi_ok) return false;
  } else if (napi_get_null(env, &value) != napi_ok) {
    return false;
  }
  return napi_set_named_property(env, entry, name, value) == napi_ok;
}

static napi_value readSnapshot(napi_env env, napi_callback_info info) {
  napi_value nullValue;
  if (napi_get_null(env, &nullValue) != napi_ok) return NULL;
  if (!NSThread.isMainThread) return nullValue;

  @autoreleasepool {
    for (int attempt = 0; attempt < 2; attempt++) {
      NSString *inputId = nil, *layoutId = nil;
      // Keep the underlying bytes alive through the last UCKeyTranslate call.
      __attribute__((objc_precise_lifetime)) NSData *data = nil;
      readSources(&inputId, &layoutId, &data);
      const UCKeyboardLayout *layout = data.length >= sizeof(UCKeyboardLayout) ? data.bytes : NULL;
      if (!inputId && !layoutId && !layout) return nullValue;

      napi_value snapshot, keys;
      if (napi_create_object(env, &snapshot) != napi_ok ||
          napi_create_object(env, &keys) != napi_ok ||
          !setSourceId(env, snapshot, "inputSourceId", inputId) ||
          !setSourceId(env, snapshot, "layoutSourceId", layoutId) ||
          napi_set_named_property(env, snapshot, "keyCharacters", keys) != napi_ok) {
        return nullValue;
      }
      if (layout) {
        UInt32 keyboardType = LMGetKbdType();
        for (size_t i = 0; i < sizeof(DOM_KEY_CODES) / sizeof(DOM_KEY_CODES[0]); i++) {
          DomKeyCode key = DOM_KEY_CODES[i];
          napi_value entry;
          if (napi_create_object(env, &entry) != napi_ok ||
              !setCharacter(env, entry, "unmodified", layout, key.keyCode, 0, keyboardType) ||
              !setCharacter(env, entry, "shifted", layout, key.keyCode, shiftKey >> 8, keyboardType) ||
              napi_set_named_property(env, keys, key.code, entry) != napi_ok) {
            return nullValue;
          }
        }
      }

      NSString *finalInputId = nil, *finalLayoutId = nil;
      readSources(&finalInputId, &finalLayoutId, NULL);
      if (sameId(inputId, finalInputId) && sameId(layoutId, finalLayoutId)) return snapshot;
    }
  }
  return nullValue;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value function;
  if (napi_create_function(env, "readSnapshot", NAPI_AUTO_LENGTH, readSnapshot, NULL, &function) !=
          napi_ok ||
      napi_set_named_property(env, exports, "readSnapshot", function) != napi_ok) {
    return NULL;
  }
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
