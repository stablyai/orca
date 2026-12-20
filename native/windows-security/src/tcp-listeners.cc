#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>

#include "tcp-listeners.h"

#include <cstddef>
#include <cstring>
#include <memory>
#include <new>
#include <string>

namespace {

constexpr DWORD kMaxBytes = 256 * 1024;
constexpr DWORD kMaxListeners = 4096;

class TcpListenersWorker final : public Napi::AsyncWorker {
 public:
  explicit TcpListenersWorker(Napi::Env env)
      : Napi::AsyncWorker(env), deferred_(Napi::Promise::Deferred::New(env)) {}

  Napi::Promise Promise() { return deferred_.Promise(); }

  void Execute() override {
    // Neither address family is authoritative on its own.
    if (!Read<MIB_TCPTABLE_OWNER_PID, MIB_TCPROW_OWNER_PID>(AF_INET) ||
        !Read<MIB_TCP6TABLE_OWNER_PID, MIB_TCP6ROW_OWNER_PID>(AF_INET6)) {
      SetError("Incomplete Windows TCP listener snapshot");
    }
  }

  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

  void OnOK() override {
    // A single string avoids building a JS object per row on the event loop.
    deferred_.Resolve(Napi::String::New(Env(), std::to_string(count_) + rows_ + "\n"));
  }

 private:
  template <typename Table, typename Row>
  bool Read(ULONG family) {
    constexpr size_t header = offsetof(Table, table);
    DWORD size = 0;
    for (int attempt = 0; attempt < 4; ++attempt) {
      const DWORD capacity = size;
      if (capacity > kMaxBytes) return false;
      std::unique_ptr<BYTE[]> bytes(capacity ? new (std::nothrow) BYTE[capacity] : nullptr);
      if (capacity && !bytes) return false;
      const DWORD status = GetExtendedTcpTable(bytes.get(), &size, TRUE, family,
                                               TCP_TABLE_OWNER_PID_LISTENER, 0);
      if (status == ERROR_INSUFFICIENT_BUFFER) continue;
      if (status != NO_ERROR || size > capacity || size < header) return false;

      DWORD count;
      std::memcpy(&count, bytes.get(), sizeof(count));
      if (count > kMaxListeners - count_ || count > (size - header) / sizeof(Row)) return false;
      for (DWORD index = 0; index < count; ++index) {
        Row row;
        std::memcpy(&row, bytes.get() + header + index * sizeof(Row), sizeof(Row));
        const auto port = ntohs(static_cast<u_short>(row.dwLocalPort));
        if (row.dwState != MIB_TCP_STATE_LISTEN || !port) return false;
        rows_ += "\n" + std::to_string(row.dwOwningPid) + " ";
        if (!AppendAddress(row)) return false;
        rows_ += ":" + std::to_string(port);
      }
      count_ += count;
      return true;
    }
    return false;
  }

  bool AppendAddress(const MIB_TCPROW_OWNER_PID& row) {
    char host[INET_ADDRSTRLEN];
    if (!InetNtopA(AF_INET, &row.dwLocalAddr, host, sizeof(host))) return false;
    rows_ += host;
    return true;
  }

  bool AppendAddress(const MIB_TCP6ROW_OWNER_PID& row) {
    char host[INET6_ADDRSTRLEN];
    if (!InetNtopA(AF_INET6, row.ucLocalAddr, host, sizeof(host))) return false;
    rows_ += "[";
    rows_ += host;
    if (row.dwLocalScopeId) rows_ += "%" + std::to_string(ntohl(row.dwLocalScopeId));
    rows_ += "]";
    return true;
  }

  Napi::Promise::Deferred deferred_;
  DWORD count_ = 0;
  std::string rows_;
};

}  // namespace

Napi::Value TcpListenersAsync(const Napi::CallbackInfo& info) {
  auto* worker = new TcpListenersWorker(info.Env());
  auto promise = worker->Promise();
  worker->Queue();
  return promise;
}
