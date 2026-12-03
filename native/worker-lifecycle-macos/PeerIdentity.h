#ifndef ORCA_WORKER_PEER_IDENTITY_H
#define ORCA_WORKER_PEER_IDENTITY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct wl_gate wl_gate;
typedef struct wl_listener wl_listener;
typedef enum {
  WL_ANCHOR_SHELL = 1,
  WL_ANCHOR_LOGIN = 2,
} wl_anchor_mode;

// Broker consumes the owning PTY master on fd 3; client closes fd 3 before using APIs.
wl_gate *wl_gate_create(bool broker);
void wl_gate_destroy(wl_gate *gate);
int32_t wl_gate_pid(const wl_gate *gate);
uint32_t wl_gate_version(const wl_gate *gate);
wl_anchor_mode wl_gate_anchor_mode(const wl_gate *gate);
int32_t wl_gate_anchor_pid(const wl_gate *gate);
// Login mode returns the private kernel unique-info idversion, not an audit token.
uint32_t wl_gate_anchor_version(const wl_gate *gate);
int32_t wl_gate_shell_pid(const wl_gate *gate);
uint32_t wl_gate_shell_version(const wl_gate *gate);
int32_t wl_gate_codex_pid(const wl_gate *gate);
uint32_t wl_gate_codex_version(const wl_gate *gate);
// One attempt per gate. Failure leaves roots/attach disabled and cannot be retried.
bool wl_gate_register(wl_gate *gate, wl_anchor_mode anchor_mode,
                      int32_t anchor_pid, int32_t shell_pid,
                      const char *codex_path, const char *const *launcher_paths,
                      size_t launcher_count);
bool wl_gate_roots_current(wl_gate *gate);
bool wl_gate_attach(wl_gate *gate, int socket_fd);
bool wl_gate_peer_current(wl_gate *gate, int socket_fd);
void wl_gate_detach(wl_gate *gate);
bool wl_gate_host_current(wl_gate *gate, int socket_fd, int32_t pid, uint32_t version);
bool wl_random_bytes(uint8_t *bytes, size_t length);

wl_listener *wl_listener_open(const char *path);
int wl_listener_descriptor(const wl_listener *listener);
void wl_listener_close(wl_listener *listener);
int wl_socket_connect(const char *path);
int wl_socket_accept(int listener);
bool wl_prepare_descriptor(int fd);

#endif
