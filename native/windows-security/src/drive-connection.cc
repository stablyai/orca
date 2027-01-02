// The share behind each network drive letter, for this logon only. The connection list
// (WNetEnumResource, WScript.Network) mixes in other logons' drives, so it can name the wrong one.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winnetwk.h>

#include "drive-connection.h"

#include <string>
#include <vector>

namespace {

// Longer than any drive target: an NT path holds at most 32767 wide chars.
constexpr DWORD kTargetMax = 32768;
// `subst` can name another `subst`; a few hops cover any real chain and end a loop.
constexpr int kSubstHops = 4;

bool StartsWith(const std::wstring& text, const wchar_t* prefix) {
  return text.compare(0, wcslen(prefix), prefix) == 0;
}

struct Connection {
  // False only when Windows has nothing connected at the letter in this logon.
  bool present;
  std::wstring share;
};

// Neither call opens the drive: one asks the network provider, the other reads the device name.
Connection ConnectionOfLetter(wchar_t letter) {
  std::vector<wchar_t> buffer(kTargetMax);
  std::wstring tail;
  for (int hop = 0; hop < kSubstHops; hop++) {
    const wchar_t device[] = {letter, L':', L'\0'};
    DWORD length = kTargetMax;
    const DWORD status = WNetGetConnectionW(device, buffer.data(), &length);
    if (status == NO_ERROR) {
      return {true, std::wstring(buffer.data()) + tail};
    }
    if (QueryDosDeviceW(device, buffer.data(), kTargetMax) == 0) {
      const bool absent = hop == 0 && GetLastError() == ERROR_FILE_NOT_FOUND;
      return {!absent, L""};
    }
    const std::wstring target(buffer.data());
    // A saved mapping Windows reconnects on first use already holds a redirector's device (`\;Z:`).
    if (hop == 0 && status == ERROR_CONNECTION_UNAVAIL &&
        target.find(std::wstring(L"\\;") + letter + L':') != std::wstring::npos) {
      return {false, L""};
    }
    if (StartsWith(target, L"\\??\\UNC\\")) {
      return {true, L"\\\\" + target.substr(8) + tail};
    }
    // Only `subst` targets start with `\??\`; a disk has a device name, a share its redirector's.
    if (!StartsWith(target, L"\\??\\") || target.size() < 6 || target[5] != L':') {
      const bool redirected = target.find(L"\\;") != std::wstring::npos;
      return {true, redirected ? L"" : std::wstring(1, letter) + L":" + tail};
    }
    letter = target[4];
    tail = target.substr(6) + tail;
  }
  return {true, L""};
}

class DriveConnectionsWorker : public Napi::AsyncWorker {
 public:
  DriveConnectionsWorker(Napi::Env env, std::vector<wchar_t> letters)
      : Napi::AsyncWorker(env), deferred_(Napi::Promise::Deferred::New(env)),
        letters_(std::move(letters)) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    for (wchar_t letter : letters_) {
      connections_.push_back(ConnectionOfLetter(letter));
    }
  }

  void OnOK() override {
    auto env = Env();
    auto shares = Napi::Array::New(env, connections_.size());
    for (uint32_t index = 0; index < connections_.size(); index++) {
      const auto& [present, share] = connections_[index];
      if (present && share.empty()) {
        shares.Set(index, env.Null());
      } else {
        shares.Set(index, Napi::String::New(env, reinterpret_cast<const char16_t*>(share.data()),
                                            share.size()));
      }
    }
    deferred_.Resolve(shares);
  }

 private:
  Napi::Promise::Deferred deferred_;
  std::vector<wchar_t> letters_;
  std::vector<Connection> connections_;
};

}  // namespace

// driveConnectionsAsync(letters): each letter's share or local path, '' for none, null if unnamed.
Napi::Value DriveConnectionsAsync(const Napi::CallbackInfo& info) {
  auto env = info.Env();
  std::vector<wchar_t> letters;
  const bool isText = info.Length() > 0 && info[0].IsString();
  if (isText) {
    for (char16_t letter : info[0].As<Napi::String>().Utf16Value()) {
      if (letter < u'A' || letter > u'Z') {
        letters.clear();
        break;
      }
      letters.push_back(static_cast<wchar_t>(letter));
    }
  }
  if (letters.empty()) {
    Napi::TypeError::New(env, "driveConnectionsAsync(letters: string) takes letters A-Z")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* worker = new DriveConnectionsWorker(env, std::move(letters));
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
