#import <AppKit/AppKit.h>
#include <node_api.h>

static void deliver(napi_env env, napi_value callback, void *context, void *data) {
  (void)context;
  NSData *bytes = CFBridgingRelease(data);
  if (!env || !callback) {
    return;
  }
  napi_value receiver, text;
  napi_get_undefined(env, &receiver);
  if (!bytes || napi_create_string_utf8(env, bytes.bytes ?: "", bytes.length, &text) != napi_ok) {
    napi_get_null(env, &text);
  }
  napi_call_function(env, receiver, callback, 1, &text, NULL);
}

static napi_value generation(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value count;
  @try {
    napi_create_int64(env, NSPasteboard.generalPasteboard.changeCount, &count);
  } @catch (NSException *exception) {
    (void)exception;
    napi_create_int64(env, -1, &count);
  }
  return count;
}

// Electron probes bookmark data while listing formats. Resolve only the representation it will ask for.
static NSData *readPasteboard(NSPasteboard *board, NSString *format) {
  if ([format isEqualToString:@"text"]) {
    NSString *text = [board stringForType:NSPasteboardTypeString];
    if (!text && [board.types containsObject:NSPasteboardTypeString]) {
      return nil;
    }
    return [(text ?: @"") dataUsingEncoding:NSUTF8StringEncoding];
  }

  if ([format isEqualToString:@"fileType"]) {
    NSArray *types = @[ NSPasteboardTypeFileURL, @"NSFilenamesPboardType", @"text/uri-list" ];
    return [([board availableTypeFromArray:types] ?: @"") dataUsingEncoding:NSUTF8StringEncoding];
  }
  if ([format isEqualToString:@"types"]) {
    for (NSString *type in @[@"public.url-name", NSPasteboardTypeURL]) {
      if ([board.types containsObject:type] && ![board dataForType:type]) {
        return nil;
      }
    }
  } else if ([format isEqualToString:@"text/uri-list"]) {
    for (NSPasteboardItem *item in board.pasteboardItems) {
      if ([item.types containsObject:NSPasteboardTypeFileURL] &&
          ![item dataForType:NSPasteboardTypeFileURL]) {
        return nil;
      }
    }
  } else {
    NSArray *types = @[ format ];
    if ([format isEqualToString:@"text/html"]) {
      types = @[ NSPasteboardTypeHTML, NSPasteboardTypeRTF ];
    } else if ([format isEqualToString:@"image/png"]) {
      types = @[ NSPasteboardTypePNG, NSPasteboardTypeTIFF ];
    }
    NSString *type = [board availableTypeFromArray:types];
    if (type && ![board dataForType:type]) {
      return nil;
    }
  }
  return [NSData data];
}

static napi_value readFormat(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3], name, result;
  char type[96];
  int64_t expected;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  napi_create_string_utf8(env, "readClipboard", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function done;
  if (argc != 3 || napi_get_value_int64(env, args[0], &expected) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], type, sizeof(type), NULL) != napi_ok ||
      napi_create_threadsafe_function(env, args[2], NULL, name, 1, 1, NULL, NULL, NULL,
                                      deliver, &done) != napi_ok) {
    napi_throw_error(env, NULL, "Could not start clipboard read");
    return NULL;
  }
  NSString *format = [NSString stringWithUTF8String:type];
  napi_unref_threadsafe_function(env, done);
  // A promised item can tie up a thread for minutes. Keep libuv's file I/O workers available.
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
      NSData *bytes = nil;
      @try {
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if (expected >= 0 && board.changeCount == expected) {
          bytes = readPasteboard(board, format);
        }
      } @catch (NSException *exception) {
        (void)exception;
      }
      void *payload = (void *)CFBridgingRetain(bytes);
      napi_status status = napi_call_threadsafe_function(done, payload, napi_tsfn_nonblocking);
      if (status != napi_ok && payload) {
        CFRelease(payload);
      }
      if (status != napi_closing) {
        napi_release_threadsafe_function(done, napi_tsfn_release);
      }
    }
  });
  napi_get_undefined(env, &result);
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value count, read;
  napi_create_function(env, "changeCount", NAPI_AUTO_LENGTH, generation, NULL, &count);
  napi_create_function(env, "read", NAPI_AUTO_LENGTH, readFormat, NULL, &read);
  napi_set_named_property(env, exports, "changeCount", count);
  napi_set_named_property(env, exports, "read", read);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
