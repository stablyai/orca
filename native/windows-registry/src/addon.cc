// Read-only Windows registry value enumeration for Orca, and the id of the current sign-in.
//
// Vendored from windows-native-registry@3.2.2 (MIT, Eugene Pankov), reduced to the one
// entry point Orca calls. The upstream write surface (setValue/createKey/deleteKey) is
// deliberately absent: Orca only ever reads, and shipping RegDeleteTreeW in the app is
// capability we have no use for.
//
// Two upstream defects are fixed here rather than carried over:
//   - the name/data scratch buffers were file-scope statics, so two concurrent reads
//     scribbled over each other; they are per-call locals now (heap for the 1 MB data
//     buffer, which is too large for a thread's stack).
//   - createKey/deleteKey called .c_str() on a temporary Utf16Value(); that use-after-free
//     left with the write surface.
//
// Unlike upstream, getKey reserves null for an absent key (ERROR_FILE_NOT_FOUND /
// ERROR_PATH_NOT_FOUND) and throws on every other failure — denied opens, enumeration
// errors, malformed string data — so managed-policy reads fail closed instead of
// mistaking an unreadable policy key for an unmanaged host.

#include <napi.h>
#include <windows.h>
#include <sddl.h>

#include <memory>
#include <string>
#include <vector>

namespace {

// Registry value names cap at 32767 wide chars; data at 1 MB, matching upstream's ceiling.
constexpr DWORD kNameMax = 32767;
constexpr DWORD kDataMax = 1024 * 1024;
// Contract v2: getKey returns null only for absent keys and throws on open/enum/malformed errors.
constexpr uint32_t kContractVersion = 2;

Napi::Value GetKey(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsString()) {
    Napi::TypeError::New(env, "getKey(root: number, path: string)").ThrowAsJavaScriptException();
    return env.Null();
  }

  auto root = reinterpret_cast<HKEY>(static_cast<intptr_t>(info[0].As<Napi::Number>().Int64Value()));
  auto path = info[1].As<Napi::String>().Utf16Value();

  HKEY key = nullptr;
  LSTATUS openStatus =
      RegOpenKeyExW(root, reinterpret_cast<LPCWSTR>(path.c_str()), 0, KEY_READ, &key);
  if (openStatus != ERROR_SUCCESS) {
    if (openStatus == ERROR_FILE_NOT_FOUND || openStatus == ERROR_PATH_NOT_FOUND) {
      return env.Null();
    }
    // Null is reserved for an absent key. Any other failure (ERROR_ACCESS_DENIED, transient
    // errors) must surface so policy readers fail closed instead of treating it as unmanaged.
    Napi::Error::New(env, "RegOpenKeyExW failed with status " + std::to_string(openStatus))
        .ThrowAsJavaScriptException();
    return env.Null();
  }

  // +2 on data so the two-wide-char terminator below always lands inside the buffer.
  std::vector<WCHAR> name(kNameMax);
  auto data = std::make_unique<BYTE[]>(kDataMax + 2);

  auto values = Napi::Array::New(env);
  DWORD index = 0;
  std::string errorMessage;

  while (true) {
    Napi::HandleScope valueScope(env);
    DWORD nameLength = kNameMax - 1;
    DWORD dataLength = kDataMax - 1;
    DWORD valueType = 0;

    LSTATUS error = RegEnumValueW(key, index, name.data(), &nameLength, nullptr, &valueType,
                                  data.get(), &dataLength);
    if (error != ERROR_SUCCESS) {
      if (error == ERROR_NO_MORE_ITEMS) {
        break;
      }
      errorMessage = "RegEnumValueW failed with status " + std::to_string(error);
      break;
    }

    auto entry = Napi::Object::New(env);
    entry.Set("name", Napi::String::New(env, reinterpret_cast<char16_t*>(name.data()), nameLength));
    entry.Set("type", Napi::Number::New(env, static_cast<uint32_t>(valueType)));

    // RegEnumValueW reports a byte count, and the registry does not enforce that a string
    // type holds a whole number of WCHARs. On an odd count the terminator appended below
    // straddles a character boundary, so Napi's NAPI_AUTO_LENGTH scan runs past the value.
    const bool isUtf16 =
        valueType == REG_SZ || valueType == REG_EXPAND_SZ || valueType == REG_MULTI_SZ;
    if (isUtf16 && dataLength % sizeof(WCHAR) != 0) {
      errorMessage = "Registry string value has a malformed odd byte length";
      break;
    }

    if (valueType == REG_SZ || valueType == REG_EXPAND_SZ) {
      // RegEnumValueW does not guarantee a terminator when the stored value lacks one.
      data[dataLength] = 0;
      data[dataLength + 1] = 0;
      entry.Set("value", Napi::String::New(env, reinterpret_cast<char16_t*>(data.get())));
    } else if (valueType == REG_DWORD) {
      DWORD dword = 0;
      if (dataLength >= sizeof(DWORD)) {
        memcpy(&dword, data.get(), sizeof(DWORD));
      }
      entry.Set("value", Napi::Number::New(env, static_cast<uint32_t>(dword)));
    } else if (valueType == REG_BINARY) {
      auto bytes = Napi::Array::New(env, dataLength);
      for (DWORD i = 0; i < dataLength; i += 1024) {
        Napi::HandleScope chunkScope(env);
        const DWORD chunkEnd = (dataLength - i < 1024) ? dataLength : i + 1024;
        for (DWORD j = i; j < chunkEnd; j++) {
          bytes.Set(j, Napi::Number::New(env, static_cast<uint32_t>(data[j])));
        }
      }
      entry.Set("value", bytes);
    } else if (valueType == REG_MULTI_SZ) {
      data[dataLength] = 0;
      data[dataLength + 1] = 0;
      auto parts = Napi::Array::New(env);
      DWORD pos = 0;
      uint32_t partIndex = 0;
      // dataLength includes the trailing empty string's terminator; stop before it.
      while (dataLength >= 2 && pos < dataLength - 2) {
        const auto* ptr = reinterpret_cast<const char16_t*>(data.get() + pos);
        const size_t len = std::char_traits<char16_t>::length(ptr);
        parts.Set(partIndex++, Napi::String::New(env, ptr, len));
        pos += static_cast<DWORD>((len + 1) * sizeof(char16_t));
      }
      entry.Set("value", parts);
    }

    values.Set(index++, entry);
  }

  RegCloseKey(key);
  if (!errorMessage.empty()) {
    Napi::Error::New(env, errorMessage).ThrowAsJavaScriptException();
    return env.Null();
  }
  return values;
}

// The logon SID of this process (S-1-5-5-X-Y), as `whoami /logonid` prints it, without a child process.
Napi::Value LogonSid(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) {
    return env.Null();
  }
  alignas(TOKEN_GROUPS) BYTE buffer[sizeof(TOKEN_GROUPS) + SECURITY_MAX_SID_SIZE];
  DWORD size = 0;
  const BOOL read = GetTokenInformation(token, TokenLogonSid, buffer, sizeof(buffer), &size);
  CloseHandle(token);
  const auto* groups = reinterpret_cast<const TOKEN_GROUPS*>(buffer);
  LPWSTR text = nullptr;
  if (!read || groups->GroupCount < 1 || !ConvertSidToStringSidW(groups->Groups[0].Sid, &text)) {
    return env.Null();
  }
  auto sid = Napi::String::New(env, reinterpret_cast<const char16_t*>(text));
  LocalFree(text);
  return sid;
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getKey", Napi::Function::New(env, GetKey));
  exports.Set("logonSid", Napi::Function::New(env, LogonSid));
  exports.Set("contractVersion", Napi::Number::New(env, kContractVersion));
  return exports;
}

NODE_API_MODULE(orca_windows_registry, Init)
