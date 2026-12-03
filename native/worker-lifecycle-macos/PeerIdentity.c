#include "PeerIdentity.h"

#include <Security/Security.h>
#include <bsm/libbsm.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach/mach.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/proc.h>
#include <sys/stat.h>
#include <sys/ttycom.h>
#include <sys/un.h>
#include <unistd.h>

typedef struct {
  mach_port_t task;
  audit_token_t audit;
  pid_t parent;
} process_pin;

// Private XNU ABI, not an SDK availability promise. Only these three identity
// fields are interpreted; offset 36 changed meaning between published sources.
// A failed/short/unknown-sized response is never replaced by a PID-only check.
enum { WL_PROC_PIDUNIQIDENTIFIERINFO = 17 };
typedef struct {
  uint8_t executable_uuid[16];
  uint64_t unique_id;
  uint64_t parent_unique_id;
  int32_t idversion;
  uint32_t unused_at_36;
  uint64_t unused_at_40;
  uint64_t unused_at_48;
} unique_info;
_Static_assert(sizeof(unique_info) == 56, "unexpected unique-info ABI size");
_Static_assert(offsetof(unique_info, unique_id) == 16, "unexpected unique-id offset");
_Static_assert(offsetof(unique_info, parent_unique_id) == 24, "unexpected parent-id offset");
_Static_assert(offsetof(unique_info, idversion) == 32, "unexpected idversion offset");

typedef struct {
  pid_t pid;
  unique_info identity;
} login_pin;

struct wl_gate {
  process_pin *self, *owner, *anchor, *shell, *codex, *launcher, *helper, *host;
  SecRequirementRef own_code, codex_code, launcher_codes[4];
  size_t launcher_count;
  bool registration_attempted, registered;
  wl_anchor_mode anchor_mode;
  login_pin login;
  unique_info owner_unique, shell_unique;
  int pty_master;
  uint32_t tty_device;
};

struct wl_listener {
  int fd;
  bool owns_path;
  dev_t device;
  ino_t inode;
  char path[sizeof(((struct sockaddr_un *)0)->sun_path)];
};

static bool master_device(int fd, uint32_t *device) {
  struct stat master, slave;
  char name[128] = {0};
  int flags = fcntl(fd, F_GETFD);
  if (flags < 0 || !(flags & FD_CLOEXEC) || fstat(fd, &master) || !S_ISCHR(master.st_mode) ||
      ioctl(fd, TIOCPTYGNAME, name) || !memchr(name, 0, sizeof(name)) ||
      strncmp(name, "/dev/", 5) || lstat(name, &slave) || !S_ISCHR(slave.st_mode) ||
      (uint32_t)slave.st_rdev == UINT32_MAX) return false;
  *device = (uint32_t)slave.st_rdev;
  return true;
}

static bool master_current(const wl_gate *gate) {
  uint32_t device;
  return gate->pty_master == 3 && master_device(gate->pty_master, &device) &&
         device == gate->tty_device;
}

static bool read_audit(mach_port_t task, audit_token_t *audit) {
  mach_msg_type_number_t count = TASK_AUDIT_TOKEN_COUNT;
  return task_info(task, TASK_AUDIT_TOKEN, (task_info_t)audit, &count) == KERN_SUCCESS &&
         count == TASK_AUDIT_TOKEN_COUNT;
}

static bool same_audit(audit_token_t a, audit_token_t b) {
  return memcmp(&a, &b, sizeof(a)) == 0;
}

static bool parent_of(pid_t pid, pid_t *parent) {
  struct proc_bsdinfo info = {0};
  if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info) ||
      info.pbi_pid != (uint32_t)pid || info.pbi_status == SZOMB) return false;
  *parent = (pid_t)info.pbi_ppid;
  return *parent > 0;
}

static void drop_pin(process_pin *pin) {
  if (!pin) return;
  if (pin->task != MACH_PORT_NULL) mach_port_deallocate(mach_task_self(), pin->task);
  free(pin);
}

static process_pin *pin_process(pid_t pid) {
  if (pid <= 0) return NULL;
  process_pin *pin = calloc(1, sizeof(*pin));
  if (!pin) return NULL;
  audit_token_t after;
  pid_t parent_after;
  if (task_name_for_pid(mach_task_self(), pid, &pin->task) != KERN_SUCCESS ||
      !read_audit(pin->task, &pin->audit) || audit_token_to_pid(pin->audit) != pid ||
      audit_token_to_euid(pin->audit) != geteuid() || !parent_of(pid, &pin->parent) ||
      !parent_of(pid, &parent_after) || parent_after != pin->parent ||
      !read_audit(pin->task, &after) || !same_audit(pin->audit, after)) {
    drop_pin(pin);
    return NULL;
  }
  return pin;
}

static bool pin_current(const process_pin *pin) {
  if (!pin) return false;
  audit_token_t before, after;
  if (!read_audit(pin->task, &before) || !same_audit(before, pin->audit)) return false;
  process_pin *fresh = pin_process(audit_token_to_pid(pin->audit));
  bool matches = fresh && same_audit(fresh->audit, pin->audit) && fresh->parent == pin->parent &&
                 read_audit(pin->task, &after) && same_audit(after, pin->audit);
  drop_pin(fresh);
  return matches;
}

static bool pin_has_tty(const process_pin *pin, uint32_t device) {
  if (!pin_current(pin)) return false;
  struct proc_bsdinfo before = {0}, after = {0};
  pid_t pid = audit_token_to_pid(pin->audit);
  uint32_t flags = PROC_FLAG_CTTY | PROC_FLAG_CONTROLT;
  return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &before, sizeof(before)) == sizeof(before) &&
         before.pbi_pid == (uint32_t)pid && before.e_tdev == device &&
         (before.pbi_flags & flags) == flags &&
         proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &after, sizeof(after)) == sizeof(after) &&
         after.pbi_pid == (uint32_t)pid && after.e_tdev == device &&
         (after.pbi_flags & flags) == flags && pin_current(pin);
}

static bool read_unique(pid_t pid, unique_info *identity) {
  memset(identity, 0, sizeof(*identity));
  return pid > 0 &&
    proc_pidinfo(pid, WL_PROC_PIDUNIQIDENTIFIERINFO, 0, identity, sizeof(*identity)) ==
      sizeof(*identity) && identity->unique_id != 0 && identity->parent_unique_id != 0;
}

static bool same_unique(const unique_info *a, const unique_info *b) {
  return a->unique_id == b->unique_id && a->parent_unique_id == b->parent_unique_id &&
         a->idversion == b->idversion;
}

static bool unique_for_pin(const process_pin *pin, unique_info *identity) {
  return pin_current(pin) && read_unique(audit_token_to_pid(pin->audit), identity) &&
    (uint32_t)identity->idversion == (uint32_t)audit_token_to_pidversion(pin->audit) &&
    pin_current(pin);
}

static bool login_parent_current(const wl_gate *gate) {
  struct proc_bsdshortinfo info = {0};
  return proc_pidinfo(gate->login.pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof(info)) ==
      sizeof(info) && info.pbsi_pid == (uint32_t)gate->login.pid &&
    info.pbsi_status != SZOMB && info.pbsi_uid == 0 &&
    info.pbsi_ruid == audit_token_to_euid(gate->owner->audit) &&
    info.pbsi_ppid == (uint32_t)audit_token_to_pid(gate->owner->audit);
}

static bool login_image_current(pid_t pid) {
  char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
  int size = proc_pidpath(pid, path, sizeof(path));
  return size > 0 && size < (int)sizeof(path) && memchr(path, 0, sizeof(path)) &&
         strcmp(path, "/usr/bin/login") == 0;
}

// Unlike shell/owner pins, login has no task-name right: setuid login is protected.
// Its kernel unique ID/version is sandwiched between real owner/shell audit checks.
// parent_unique_id is a birth relationship, so current PPIDs are also mandatory.
static bool login_roots_current(const wl_gate *gate) {
  unique_info owner_before, shell_before, login_before, login_after, shell_after, owner_after;
  return gate->anchor_mode == WL_ANCHOR_LOGIN && gate->login.pid > 0 &&
    gate->shell && gate->shell->parent == gate->login.pid && master_current(gate) &&
    unique_for_pin(gate->owner, &owner_before) &&
    same_unique(&owner_before, &gate->owner_unique) &&
    unique_for_pin(gate->shell, &shell_before) &&
    same_unique(&shell_before, &gate->shell_unique) &&
    read_unique(gate->login.pid, &login_before) &&
    same_unique(&login_before, &gate->login.identity) &&
    login_before.parent_unique_id == owner_before.unique_id &&
    shell_before.parent_unique_id == login_before.unique_id &&
    login_parent_current(gate) && login_image_current(gate->login.pid) &&
    pin_has_tty(gate->shell, gate->tty_device) && login_parent_current(gate) &&
    read_unique(gate->login.pid, &login_after) && same_unique(&login_before, &login_after) &&
    unique_for_pin(gate->shell, &shell_after) && same_unique(&shell_before, &shell_after) &&
    unique_for_pin(gate->owner, &owner_after) && same_unique(&owner_before, &owner_after) &&
    master_current(gate);
}

static bool anchor_current(const wl_gate *gate) {
  if (gate->anchor_mode == WL_ANCHOR_LOGIN) return login_roots_current(gate);
  return gate->anchor_mode == WL_ANCHOR_SHELL && gate->anchor && gate->shell &&
    gate->anchor->parent == audit_token_to_pid(gate->owner->audit) &&
    pin_has_tty(gate->anchor, gate->tty_device) && pin_has_tty(gate->shell, gate->tty_device) &&
    (audit_token_to_pid(gate->anchor->audit) == audit_token_to_pid(gate->shell->audit) ||
     gate->shell->parent == audit_token_to_pid(gate->anchor->audit));
}

static bool safe_signing_info(CFDictionaryRef info) {
  CFTypeRef flags_value = CFDictionaryGetValue(info, kSecCodeInfoFlags);
  int64_t flags = 0;
  if (!flags_value || CFGetTypeID(flags_value) != CFNumberGetTypeID() ||
      !CFNumberGetValue(flags_value, kCFNumberSInt64Type, &flags) ||
      !(flags & kSecCodeSignatureRuntime)) return false;
  CFTypeRef ent = CFDictionaryGetValue(info, kSecCodeInfoEntitlementsDict);
  CFTypeRef blob = CFDictionaryGetValue(info, kSecCodeInfoEntitlements);
  return (!ent && !blob) || (ent && CFGetTypeID(ent) == CFDictionaryGetTypeID() &&
                             CFDictionaryGetCount(ent) == 0);
}

static SecRequirementRef requirement_from_info(CFDictionaryRef info) {
  CFTypeRef value = CFDictionaryGetValue(info, kSecCodeInfoUnique);
  if (!value || CFGetTypeID(value) != CFDataGetTypeID() || CFDataGetLength(value) != 20)
    return NULL;
  const UInt8 *bytes = CFDataGetBytePtr(value);
  char hash[41];
  static const char hex[] = "0123456789abcdef";
  for (int i = 0; i < 20; i++) {
    hash[2 * i] = hex[bytes[i] >> 4];
    hash[2 * i + 1] = hex[bytes[i] & 15];
  }
  hash[40] = 0;
  CFStringRef text = CFStringCreateWithFormat(NULL, NULL, CFSTR("cdhash H\"%s\""), hash);
  SecRequirementRef requirement = NULL;
  OSStatus status = SecRequirementCreateWithString(text, kSecCSDefaultFlags, &requirement);
  CFRelease(text);
  return status == errSecSuccess ? requirement : NULL;
}

static SecRequirementRef own_requirement(void) {
  SecCodeRef code = NULL;
  CFDictionaryRef info = NULL;
  SecRequirementRef requirement = NULL;
  if (SecCodeCopySelf(kSecCSDefaultFlags, &code) == errSecSuccess &&
      SecCodeCheckValidity(code, kSecCSDefaultFlags, NULL) == errSecSuccess &&
      SecCodeCopySigningInformation((SecStaticCodeRef)code,
        kSecCSSigningInformation | kSecCSDynamicInformation, &info) == errSecSuccess &&
      safe_signing_info(info)) requirement = requirement_from_info(info);
  if (info) CFRelease(info);
  if (code) CFRelease(code);
  return requirement;
}

static SecRequirementRef path_requirement(const char *path) {
  if (!path || path[0] != '/' || strlen(path) >= PROC_PIDPATHINFO_MAXSIZE) return NULL;
  CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path,
                                                       strlen(path), false);
  if (!url) return NULL;
  SecStaticCodeRef code = NULL;
  CFDictionaryRef info = NULL;
  SecRequirementRef requirement = NULL;
  if (SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &code) == errSecSuccess &&
      SecStaticCodeCheckValidity(code, kSecCSStrictValidate, NULL) == errSecSuccess &&
      SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info) == errSecSuccess)
    requirement = requirement_from_info(info);
  if (info) CFRelease(info);
  if (code) CFRelease(code);
  CFRelease(url);
  return requirement;
}

static bool code_matches_policy(const process_pin *pin, SecRequirementRef requirement,
                                bool strict, SecRequirementRef excluded) {
  if (!pin_current(pin) || !requirement) return false;
  CFDataRef token = CFDataCreate(NULL, (const UInt8 *)&pin->audit, sizeof(pin->audit));
  const void *keys[] = {kSecGuestAttributeAudit}, *values[] = {token};
  CFDictionaryRef attrs = CFDictionaryCreate(NULL, keys, values, 1,
      &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  SecCodeRef code = NULL;
  CFDictionaryRef info = NULL;
  bool valid = SecCodeCopyGuestWithAttributes(NULL, attrs, kSecCSDefaultFlags, &code) == errSecSuccess &&
               SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement) == errSecSuccess;
  if (valid && excluded)
    valid = SecCodeCheckValidity(code, kSecCSDefaultFlags, excluded) == errSecCSReqFailed;
  if (valid && strict)
    valid = SecCodeCopySigningInformation((SecStaticCodeRef)code,
      kSecCSSigningInformation | kSecCSDynamicInformation, &info) == errSecSuccess &&
      safe_signing_info(info);
  if (info) CFRelease(info);
  if (code) CFRelease(code);
  CFRelease(attrs);
  CFRelease(token);
  return valid && pin_current(pin);
}

static bool code_matches(const process_pin *pin, SecRequirementRef requirement, bool strict) {
  return code_matches_policy(pin, requirement, strict, NULL);
}

static bool socket_token(int fd, audit_token_t *token) {
  socklen_t size = sizeof(*token);
  return getsockopt(fd, 0, LOCAL_PEERTOKEN, token, &size) == 0 && size == sizeof(*token) &&
         audit_token_to_euid(*token) == geteuid();
}

wl_gate *wl_gate_create(bool broker) {
  if (!broker) close(3);
  wl_gate *gate = calloc(1, sizeof(*gate));
  if (!gate) return NULL;
  gate->pty_master = broker ? 3 : -1;
  if (broker) {
    int flags = fcntl(gate->pty_master, F_GETFD);
    if (flags < 0 || fcntl(gate->pty_master, F_SETFD, flags | FD_CLOEXEC) ||
        !master_device(gate->pty_master, &gate->tty_device)) {
      wl_gate_destroy(gate);
      return NULL;
    }
  }
  gate->self = pin_process(getpid());
  if (broker && gate->self) gate->owner = pin_process(gate->self->parent);
  gate->own_code = own_requirement();
  if (!gate->self || (broker && (!gate->owner || !pin_current(gate->owner))) ||
      !gate->own_code || !code_matches(gate->self, gate->own_code, true) ||
      (broker && (!pin_current(gate->owner) || !pin_current(gate->self)))) {
    wl_gate_destroy(gate);
    return NULL;
  }
  return gate;
}

void wl_gate_destroy(wl_gate *gate) {
  if (!gate) return;
  if (gate->pty_master >= 0) close(gate->pty_master);
  drop_pin(gate->self); drop_pin(gate->owner); drop_pin(gate->anchor); drop_pin(gate->shell);
  drop_pin(gate->codex); drop_pin(gate->launcher); drop_pin(gate->helper); drop_pin(gate->host);
  if (gate->own_code) CFRelease(gate->own_code);
  if (gate->codex_code) CFRelease(gate->codex_code);
  for (size_t i = 0; i < gate->launcher_count; i++) CFRelease(gate->launcher_codes[i]);
  free(gate);
}

int32_t wl_gate_pid(const wl_gate *gate) { return audit_token_to_pid(gate->self->audit); }
uint32_t wl_gate_version(const wl_gate *gate) { return audit_token_to_pidversion(gate->self->audit); }
wl_anchor_mode wl_gate_anchor_mode(const wl_gate *gate) { return gate->anchor_mode; }
int32_t wl_gate_anchor_pid(const wl_gate *gate) {
  if (gate->anchor_mode == WL_ANCHOR_LOGIN) return gate->login.pid;
  return gate->anchor ? audit_token_to_pid(gate->anchor->audit) : 0;
}
uint32_t wl_gate_anchor_version(const wl_gate *gate) {
  if (gate->anchor_mode == WL_ANCHOR_LOGIN) return (uint32_t)gate->login.identity.idversion;
  return gate->anchor ? audit_token_to_pidversion(gate->anchor->audit) : 0;
}
int32_t wl_gate_shell_pid(const wl_gate *gate) {
  return gate->shell ? audit_token_to_pid(gate->shell->audit) : 0;
}
uint32_t wl_gate_shell_version(const wl_gate *gate) {
  return gate->shell ? audit_token_to_pidversion(gate->shell->audit) : 0;
}
int32_t wl_gate_codex_pid(const wl_gate *gate) {
  return gate->codex ? audit_token_to_pid(gate->codex->audit) : 0;
}
uint32_t wl_gate_codex_version(const wl_gate *gate) {
  return gate->codex ? audit_token_to_pidversion(gate->codex->audit) : 0;
}

static bool roots_match(const wl_gate *gate) {
  return gate->codex_code && master_current(gate) &&
         pin_current(gate->owner) && pin_current(gate->self) &&
         anchor_current(gate) &&
         (!gate->codex || pin_current(gate->codex)) &&
         (!gate->launcher || pin_current(gate->launcher)) &&
         (gate->anchor_mode != WL_ANCHOR_LOGIN || login_roots_current(gate)) &&
         pin_current(gate->owner) &&
         pin_current(gate->self) && master_current(gate);
}

bool wl_gate_register(wl_gate *gate, wl_anchor_mode anchor_mode,
                      int32_t anchor_pid, int32_t shell_pid,
                      const char *codex_path, const char *const *launcher_paths,
                      size_t launcher_count) {
  if (!gate || gate->registration_attempted) return false;
  gate->registration_attempted = true;
  if (launcher_count > 4 || (launcher_count > 0 && !launcher_paths) ||
      (anchor_mode != WL_ANCHOR_SHELL && anchor_mode != WL_ANCHOR_LOGIN) ||
      !pin_current(gate->owner) ||
      !pin_current(gate->self) || !master_current(gate)) return false;
  gate->anchor_mode = anchor_mode;
  gate->shell = pin_process(shell_pid);
  if (!gate->shell) return false;
  if (anchor_mode == WL_ANCHOR_LOGIN) {
    if (anchor_pid <= 0 || anchor_pid == shell_pid) return false;
    gate->login.pid = anchor_pid;
    if (!unique_for_pin(gate->owner, &gate->owner_unique) ||
        !unique_for_pin(gate->shell, &gate->shell_unique) ||
        !read_unique(anchor_pid, &gate->login.identity)) return false;
  } else {
    gate->anchor = pin_process(anchor_pid);
  }
  if (!anchor_current(gate)) return false;
  gate->codex_code = path_requirement(codex_path);
  if (!gate->codex_code) return false;
  for (size_t i = 0; i < launcher_count; i++) {
    SecRequirementRef req = path_requirement(launcher_paths[i]);
    if (!req) return false;
    gate->launcher_codes[gate->launcher_count++] = req;
  }
  gate->registered = roots_match(gate);
  return gate->registered;
}

bool wl_gate_roots_current(wl_gate *gate) {
  return gate && gate->registered && roots_match(gate);
}

void wl_gate_detach(wl_gate *gate) {
  if (gate) { drop_pin(gate->helper); gate->helper = NULL; }
}

bool wl_gate_attach(wl_gate *gate, int fd) {
  if (!gate || gate->helper || !wl_gate_roots_current(gate)) return false;
  audit_token_t peer, after;
  if (!socket_token(fd, &peer)) return false;
  process_pin *helper = pin_process(audit_token_to_pid(peer));
  process_pin *codex = NULL, *launcher = NULL;
  bool valid = helper && same_audit(helper->audit, peer) &&
               code_matches(helper, gate->own_code, true);
  if (valid) {
    codex = pin_process(helper->parent);
    valid = codex && code_matches(codex, gate->codex_code, false) &&
            (!gate->codex || same_audit(gate->codex->audit, codex->audit));
  }
  if (valid && codex->parent != audit_token_to_pid(gate->shell->audit)) {
    launcher = pin_process(codex->parent);
    valid = launcher && launcher->parent == audit_token_to_pid(gate->shell->audit);
    bool allowed = false;
    for (size_t i = 0; valid && i < gate->launcher_count; i++)
      allowed |= code_matches_policy(launcher, gate->launcher_codes[i], false, gate->codex_code);
    valid = valid && allowed;
  }
  if (valid && gate->codex)
    valid = (!!launcher == !!gate->launcher) &&
            (!launcher || same_audit(launcher->audit, gate->launcher->audit));
  valid = valid && pin_current(helper) && pin_current(codex) &&
          (!launcher || pin_current(launcher)) && wl_gate_roots_current(gate) &&
          socket_token(fd, &after) && same_audit(peer, after);
  if (valid) {
    gate->helper = helper;
    helper = NULL;
    if (!gate->codex) {
      gate->codex = codex; codex = NULL;
      gate->launcher = launcher; launcher = NULL;
    }
  }
  drop_pin(helper); drop_pin(codex); drop_pin(launcher);
  return valid;
}

bool wl_gate_peer_current(wl_gate *gate, int fd) {
  audit_token_t before, after;
  return gate && gate->helper && socket_token(fd, &before) &&
    same_audit(before, gate->helper->audit) && wl_gate_roots_current(gate) &&
    gate->helper->parent == audit_token_to_pid(gate->codex->audit) &&
    code_matches(gate->helper, gate->own_code, true) &&
    code_matches(gate->codex, gate->codex_code, false) &&
    (!gate->launcher || pin_current(gate->launcher)) && wl_gate_roots_current(gate) &&
    socket_token(fd, &after) && same_audit(before, after);
}

bool wl_gate_host_current(wl_gate *gate, int fd, int32_t pid, uint32_t version) {
  audit_token_t peer, after;
  if (!gate || !pin_current(gate->self) || !socket_token(fd, &peer) ||
      audit_token_to_pid(peer) != pid || (uint32_t)audit_token_to_pidversion(peer) != version)
    return false;
  if (!gate->host) gate->host = pin_process(pid);
  return gate->host && same_audit(gate->host->audit, peer) &&
         code_matches(gate->host, gate->own_code, true) && pin_current(gate->self) &&
         socket_token(fd, &after) && same_audit(peer, after);
}

bool wl_random_bytes(uint8_t *bytes, size_t length) {
  return SecRandomCopyBytes(kSecRandomDefault, length, bytes) == errSecSuccess;
}

bool wl_prepare_descriptor(int fd) {
  int flags = fcntl(fd, F_GETFD), status = fcntl(fd, F_GETFL);
  return flags >= 0 && status >= 0 && fcntl(fd, F_SETFD, flags | FD_CLOEXEC) == 0 &&
         fcntl(fd, F_SETFL, status | O_NONBLOCK) == 0;
}

static bool unix_address(const char *path, struct sockaddr_un *addr) {
  if (!path || path[0] != '/' || strlen(path) >= sizeof(addr->sun_path)) return false;
  memset(addr, 0, sizeof(*addr));
  addr->sun_family = AF_UNIX;
  addr->sun_len = sizeof(*addr);
  strcpy(addr->sun_path, path);
  return true;
}

static int unix_socket(void) {
  int fd = socket(AF_UNIX, SOCK_STREAM, 0), one = 1;
  if (fd < 0) return -1;
  if (!wl_prepare_descriptor(fd) || setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one))) {
    close(fd); return -1;
  }
  return fd;
}

wl_listener *wl_listener_open(const char *path) {
  struct sockaddr_un addr;
  if (!unix_address(path, &addr)) return NULL;
  wl_listener *listener = calloc(1, sizeof(*listener));
  if (!listener) return NULL;
  listener->fd = unix_socket();
  if (listener->fd < 0) { free(listener); return NULL; }
  strcpy(listener->path, path);
  mode_t previous_mask = umask(0177);
  int bound = bind(listener->fd, (const struct sockaddr *)&addr, sizeof(addr));
  int bind_error = errno;
  umask(previous_mask);
  if (bound) {
    wl_listener_close(listener);
    errno = bind_error;
    return NULL;
  }
  struct stat created;
  if (lstat(path, &created) || !S_ISSOCK(created.st_mode)) {
    wl_listener_close(listener);
    return NULL;
  }
  listener->device = created.st_dev;
  listener->inode = created.st_ino;
  listener->owns_path = true;
  if (listen(listener->fd, 1)) {
    wl_listener_close(listener);
    return NULL;
  }
  return listener;
}

int wl_listener_descriptor(const wl_listener *listener) { return listener->fd; }

void wl_listener_close(wl_listener *listener) {
  if (!listener) return;
  if (listener->fd >= 0) close(listener->fd);
  struct stat current;
  if (listener->owns_path && !lstat(listener->path, &current) && S_ISSOCK(current.st_mode) &&
      current.st_dev == listener->device && current.st_ino == listener->inode)
    unlink(listener->path);
  free(listener);
}

int wl_socket_connect(const char *path) {
  struct sockaddr_un addr;
  if (!unix_address(path, &addr)) return -1;
  int fd = unix_socket();
  if (fd < 0) return -1;
  if (connect(fd, (const struct sockaddr *)&addr, sizeof(addr)) && errno != EINPROGRESS) {
    close(fd); return -1;
  }
  return fd;
}
int wl_socket_accept(int listener) {
  int fd = accept(listener, NULL, NULL), one = 1;
  if (fd >= 0 && (!wl_prepare_descriptor(fd) ||
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one)))) { close(fd); return -1; }
  return fd;
}
