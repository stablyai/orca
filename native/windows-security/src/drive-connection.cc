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

// Neither call opens the drive: one asks the network provider, the other reads the device name.
std::wstring ShareOfLetter(wchar_t letter) {
  std::vector<wchar_t> buffer(kTargetMax);
  std::wstring tail;
  for (int hop = 0; hop < kSubstHops; hop++) {
    const wchar_t device[] = {letter, L':', L'\0'};
    DWORD length = kTargetMax;
    if (WNetGetConnectionW(device, buffer.data(), &length) == NO_ERROR) {
      return std::wstring(buffer.data()) + tail;
    }
    if (QueryDosDeviceW(device, buffer.data(), kTargetMax) == 0) {
      return L"";
    }
    const std::wstring target(buffer.data());
    if (StartsWith(target, L"\\??\\UNC\\")) {
      return L"\\\\" + target.substr(8) + tail;
    }
    // Only `subst` targets start with `\??\`; a disk or a share has a device name.
    if (!StartsWith(target, L"\\??\\") || target.size() < 6 || target[5] != L':') {
      return L"";
    }
    letter = target[4];
    tail = target.substr(6) + tail;
  }
  return L"";
}

class DriveConnectionsWorker : public Napi::AsyncWorker {
 public:
  DriveConnectionsWorker(Napi::Env env, std::vector<wchar_t> letters)
      : Napi::AsyncWorker(env), deferred_(Napi::Promise::Deferred::New(env)),
        letters_(std::move(letters)) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    for (wchar_t letter : letters_) {
      shares_.push_back(ShareOfLetter(letter));
    }
  }

  void OnOK() override {
    auto env = Env();
    auto shares = Napi::Array::New(env, shares_.size());
    for (uint32_t index = 0; index < shares_.size(); index++) {
      const auto& share = shares_[index];
      if (share.empty()) {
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
  std::vector<std::wstring> shares_;
};

}  // namespace

// driveConnectionsAsync(letters): each letter's share, or null when it has none.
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
