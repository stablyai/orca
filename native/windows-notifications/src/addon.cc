#include <napi.h>
#include <windows.h>
#include <shlobj.h>

#include <cstdint>
#include <string>

namespace {

class RefreshPinnedIcon final : public Napi::AsyncWorker {
 public:
  explicit RefreshPinnedIcon(const Napi::CallbackInfo& info)
      : Napi::AsyncWorker(info.Env()),
        deferred_(Napi::Promise::Deferred::New(info.Env())),
        shortcut_(info[0].As<Napi::String>().Utf16Value()),
        icon_(info[1].As<Napi::String>().Utf16Value()),
        previous_resource_(info[2].As<Napi::Boolean>().Value()),
        reload_pin_(info[3].As<Napi::Boolean>().Value()) {}

  Napi::Promise Promise() const { return deferred_.Promise(); }

  void Execute() override {
    const auto shortcut = reinterpret_cast<LPCWSTR>(shortcut_.c_str());
    const auto icon = reinterpret_cast<LPCWSTR>(icon_.c_str());
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return;
    int index = -1;
    if (previous_resource_) {
      // An installer can restore the .lnk while Explorer still displays our private resource.
      index = Shell_GetCachedImageIndexW(icon, 0, 0);
    } else {
      SHFILEINFOW file{};
      if (SHGetFileInfoW(shortcut, 0, &file, sizeof(file),
                         SHGFI_ICONLOCATION | SHGFI_SYSICONINDEX) &&
          CompareStringOrdinal(file.szDisplayName, -1, icon, -1, TRUE) == CSTR_EQUAL) {
        index = file.iIcon;
      }
    }
    if (index > 0) {
      SHUpdateImageW(icon, 0, 0, index);
      if (reload_pin_ && !previous_resource_) {
        // Undocumented Explorer workaround: a same-path rename makes a pin reread its icon location.
        SHChangeNotify(SHCNE_RENAMEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, shortcut, shortcut);
      }
      SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, shortcut, nullptr);
      updated_ = true;
    }
    CoUninitialize();
  }

  void OnOK() override { deferred_.Resolve(Napi::Boolean::New(Env(), updated_)); }

 private:
  Napi::Promise::Deferred deferred_;
  std::u16string shortcut_;
  std::u16string icon_;
  bool previous_resource_;
  bool reload_pin_;
  bool updated_ = false;
};

Napi::Value RefreshPin(const Napi::CallbackInfo& info) {
  if (!info[0].IsString() || !info[1].IsString() ||
      !info[2].IsBoolean() || !info[3].IsBoolean()) {
    auto result = Napi::Promise::Deferred::New(info.Env());
    result.Resolve(Napi::Boolean::New(info.Env(), false));
    return result.Promise();
  }
  auto* worker = new RefreshPinnedIcon(info);
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}

using QueryStateData = LONG(NTAPI*)(const std::uint64_t*, const GUID*, const void*,
                                   ULONG*, void*, ULONG*);

Napi::Value GetFocusAssistState(const Napi::CallbackInfo& info) {
  const auto env = info.Env();
  static const auto query = reinterpret_cast<QueryStateData>(
      GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtQueryWnfStateData"));
  if (!query) {
    return env.Null();
  }

  // The shell publishes the active Quiet Hours profile; its format is undocumented.
  constexpr std::uint64_t activeProfile = 0x0D83063EA3BF1C75ULL;
  ULONG changeStamp = 0;
  DWORD profile = 0;
  ULONG size = sizeof(profile);
  const auto status = query(&activeProfile, nullptr, nullptr, &changeStamp, &profile, &size);
  if (status < 0 || size != sizeof(profile) || profile > 2) {
    return env.Null();
  }
  return Napi::Number::New(env, profile);
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getFocusAssistState", Napi::Function::New(env, GetFocusAssistState));
  exports.Set("refreshShortcutIcon", Napi::Function::New(env, RefreshPin));
  return exports;
}

NODE_API_MODULE(orca_windows_notifications, Init)
