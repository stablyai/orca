/*
 * orca-process-query: minimal out-of-process macOS sysctl/libproc reader.
 *
 * Isolates KERN_PROC / KERN_PROCARGS2 / PROC_PIDVNODEPATHINFO / proc_pidpath
 * from Electron main, Orca Agents daemon, orca-terminal-host, and orca-sidecar
 * so a stalled FUSE/NFS mount that pins a kernel syscall in uninterruptible
 * sleep (U state) can never make the host process unkillable (#72050) and
 * decouples macOS process observation from node-pty (#72644).
 *
 * Wire protocol (v1, big-endian):
 *   Frame: [u32 len][u8 version=1][u8 op_or_status][u32 req_id][body...]
 *   len = 6 + sizeof(body)
 */

#include <errno.h>
#include <libproc.h>
#include <paths.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <unistd.h>
#include <vis.h>
#include <xlocale.h>

#define PROTO_VERSION 1u
#define HEADER_BYTES 6u
#define MAX_REQ_PAYLOAD (64u * 1024u)
#define MAX_RESP_PAYLOAD (32u * 1024u * 1024u)
#define MAX_PIDS_PER_REQ 16384u
#define MAX_CTYPE_LEN 256u
#define MAX_TTY_LEN 256u
#define DEFAULT_ARGMAX (1024u * 1024u)

#define OP_READ_TABLE 1u
#define OP_READ_CWD 2u
#define OP_READ_PATH 3u
#define OP_PING 4u
#define OP_READ_ARGV 5u

#define STATUS_OK 0u
#define STATUS_NOT_FOUND 1u
#define STATUS_ERROR 2u

#define QFLAG_INCLUDE_COMMAND 0x01u
#define QFLAG_SELECT_PIDS 0x02u
#define QFLAG_SELECT_TTY 0x04u

#define RFLAG_SESSION_LEADER 0x01u
#define RFLAG_HAS_COMMAND 0x02u
#define RFLAG_COMMAND_INCOMPLETE 0x04u

/* ---- Big-endian helpers ---- */

static uint16_t read_u16_be(const uint8_t *p) {
  return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t read_u32_be(const uint8_t *p) {
  return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
         ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static int32_t read_i32_be(const uint8_t *p) {
  return (int32_t)read_u32_be(p);
}

static void write_u16_be(uint8_t *p, uint16_t v) {
  p[0] = (uint8_t)(v >> 8);
  p[1] = (uint8_t)(v & 0xffu);
}

static void write_u32_be(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)(v >> 24);
  p[1] = (uint8_t)((v >> 16) & 0xffu);
  p[2] = (uint8_t)((v >> 8) & 0xffu);
  p[3] = (uint8_t)(v & 0xffu);
}

static void write_i32_be(uint8_t *p, int32_t v) {
  write_u32_be(p, (uint32_t)v);
}

static void write_i64_be(uint8_t *p, int64_t v) {
  uint64_t u = (uint64_t)v;
  p[0] = (uint8_t)(u >> 56);
  p[1] = (uint8_t)((u >> 48) & 0xffu);
  p[2] = (uint8_t)((u >> 40) & 0xffu);
  p[3] = (uint8_t)((u >> 32) & 0xffu);
  p[4] = (uint8_t)((u >> 24) & 0xffu);
  p[5] = (uint8_t)((u >> 16) & 0xffu);
  p[6] = (uint8_t)((u >> 8) & 0xffu);
  p[7] = (uint8_t)(u & 0xffu);
}

/* ---- Growable byte buffer ---- */

typedef struct {
  uint8_t *data;
  size_t len;
  size_t cap;
} byte_buf_t;

static bool buf_reserve(byte_buf_t *b, size_t extra) {
  if (extra > SIZE_MAX - b->len) return false;
  size_t needed = b->len + extra;
  if (needed > MAX_RESP_PAYLOAD + 4u) return false;
  if (needed <= b->cap) return true;
  size_t next = b->cap ? b->cap : 4096u;
  while (next < needed) {
    if (next > SIZE_MAX / 2u) {
      next = needed;
      break;
    }
    next *= 2u;
  }
  if (next > MAX_RESP_PAYLOAD + 4u) next = MAX_RESP_PAYLOAD + 4u;
  uint8_t *grown = (uint8_t *)realloc(b->data, next);
  if (!grown) return false;
  b->data = grown;
  b->cap = next;
  return true;
}

static bool buf_append(byte_buf_t *b, const void *src, size_t n) {
  if (n == 0) return true;
  if (!buf_reserve(b, n)) return false;
  memcpy(b->data + b->len, src, n);
  b->len += n;
  return true;
}

static bool buf_append_u32(byte_buf_t *b, uint32_t v) {
  uint8_t tmp[4];
  write_u32_be(tmp, v);
  return buf_append(b, tmp, sizeof(tmp));
}

/* ---- Exact pipe I/O ---- */

/* Returns 1 on success, 0 on clean EOF at byte 0, -1 on error or truncated EOF. */
static int read_exact(int fd, uint8_t *dst, size_t n, bool allow_clean_eof) {
  size_t done = 0;
  while (done < n) {
    ssize_t r = read(fd, dst + done, n - done);
    if (r == 0) {
      return (allow_clean_eof && done == 0) ? 0 : -1;
    }
    if (r < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    done += (size_t)r;
  }
  return 1;
}

static bool write_exact(int fd, const uint8_t *src, size_t n) {
  size_t done = 0;
  while (done < n) {
    ssize_t w = write(fd, src + done, n - done);
    if (w <= 0) {
      if (w < 0 && errno == EINTR) continue;
      return false;
    }
    done += (size_t)w;
  }
  return true;
}

/* ---- Reusable worker state ---- */

typedef struct {
  char *args_buf;
  size_t args_cap;
  char *vis_buf;
  size_t vis_cap;
  char cached_ctype[MAX_CTYPE_LEN + 1];
  locale_t cached_locale;
  byte_buf_t resp;
} worker_state_t;

static void worker_state_destroy(worker_state_t *st) {
  free(st->args_buf);
  free(st->vis_buf);
  if (st->cached_locale != (locale_t)0) {
    freelocale(st->cached_locale);
  }
  free(st->resp.data);
}

static bool ensure_args_buf(worker_state_t *st) {
  if (st->args_buf != NULL) return true;
  int argmax = 0;
  size_t argmax_size = sizeof(argmax);
  int mib[2] = {CTL_KERN, KERN_ARGMAX};
  if (sysctl(mib, 2, &argmax, &argmax_size, NULL, 0) != 0 || argmax <= 0) {
    argmax = (int)DEFAULT_ARGMAX;
  }
  size_t cap = (size_t)argmax;
  if (cap < 4096u) cap = 4096u;
  st->args_buf = (char *)malloc(cap);
  if (!st->args_buf) return false;
  st->args_cap = cap;
  return true;
}

static locale_t get_ctype_locale(worker_state_t *st, const char *ctype) {
  if (st->cached_locale != (locale_t)0 && strcmp(st->cached_ctype, ctype) == 0) {
    return st->cached_locale;
  }
  locale_t loc = newlocale(LC_CTYPE_MASK, ctype, (locale_t)0);
  if (loc == (locale_t)0) {
    loc = newlocale(LC_CTYPE_MASK, "C", (locale_t)0);
  }
  if (loc == (locale_t)0) return (locale_t)0;
  if (st->cached_locale != (locale_t)0) {
    freelocale(st->cached_locale);
  }
  st->cached_locale = loc;
  strlcpy(st->cached_ctype, ctype, sizeof(st->cached_ctype));
  return loc;
}

/* ---- Darwin sysctl & libproc routines ---- */

/* adv_cmds ps/print.c getproclline() with show_args and without -E.
 * Fails closed (commandIncomplete) when argv[0] is empty or argc terminators
 * cannot be verified, so environment strings can never leak into command text. */
static bool read_process_args(
    pid_t pid, char *buf, size_t cap, bool preserve_nul, const char **out_ptr, size_t *out_len) {
  int mib[3] = {CTL_KERN, KERN_PROCARGS2, pid};
  size_t size = cap;
  if (size < sizeof(int) || sysctl(mib, 3, buf, &size, NULL, 0) != 0 ||
      size < sizeof(int) || size > cap) {
    return false;
  }
  char *args_base = buf + sizeof(int);
  char *end = buf + size;
  int nargs = 0;
  memcpy(&nargs, buf, sizeof(nargs));
  if (nargs <= 0) return false;
  char *cp = args_base;
  while (cp < end && *cp != '\0') cp++;
  if (cp == end) return false;
  /* Skip exec_path's NUL terminator plus XNU's pointer-alignment NUL padding. */
  cp++;
  while (cp < end && ((size_t)(cp - args_base) % sizeof(void *)) != 0) {
    if (*cp != '\0') return false;
    cp++;
  }
  if (cp >= end || *cp == '\0') return false;
  char *sp = cp;
  char *np = NULL;
  int c = 0;
  for (; c < nargs && cp < end; cp++) {
    if (*cp == '\0') {
      c++;
      if (!preserve_nul && np != NULL) *np = ' ';
      np = cp;
    }
  }
  if (c != nargs || np == NULL || np == sp) return false;
  /* *np is guaranteed '\0' (only the previous np was replaced with ' '). */
  *out_ptr = sp;
  *out_len = preserve_nul ? ((size_t)(np - sp) + 1u) : strnlen(sp, (size_t)(end - sp));
  return *out_len > 0;
}

/* ps vis-encodes the whole command (print.c get_command_and_or_args). */
static bool vis_command(
    worker_state_t *st, const char *raw, size_t raw_len, const char **out_ptr, size_t *out_len) {
  if (raw_len > (SIZE_MAX - 1u) / 4u) return false;
  size_t needed = raw_len * 4u + 1u;
  if (needed > st->vis_cap) {
    char *grown = (char *)realloc(st->vis_buf, needed);
    if (!grown) return false;
    st->vis_buf = grown;
    st->vis_cap = needed;
  }
  int length = strnvis(st->vis_buf, needed, raw, VIS_TAB | VIS_NL | VIS_NOSLASH);
  if (length < 0 || (size_t)length >= needed) return false;
  *out_ptr = st->vis_buf;
  *out_len = (size_t)length;
  return true;
}

static bool read_kinfo_list(int what, int flag, struct kinfo_proc **out_procs, size_t *out_count) {
  int mib[4] = {CTL_KERN, KERN_PROC, what, flag};
  u_int mib_len = (what == KERN_PROC_ALL) ? 3u : 4u;
  struct kinfo_proc *buf = NULL;
  for (int attempt = 0; attempt < 8; attempt++) {
    size_t size = 0;
    if (sysctl(mib, mib_len, NULL, &size, NULL, 0) != 0) {
      free(buf);
      return false;
    }
    size_t extra = size / 8u + sizeof(struct kinfo_proc) * 16u;
    if (size > SIZE_MAX - extra) {
      free(buf);
      return false;
    }
    size += extra;
    size_t slots = size / sizeof(struct kinfo_proc);
    if (slots == 0) slots = 16u;
    size_t alloc_bytes = slots * sizeof(struct kinfo_proc);
    struct kinfo_proc *grown = (struct kinfo_proc *)realloc(buf, alloc_bytes);
    if (!grown) {
      free(buf);
      return false;
    }
    buf = grown;
    size_t actual = alloc_bytes;
    if (sysctl(mib, mib_len, buf, &actual, NULL, 0) == 0) {
      *out_procs = buf;
      *out_count = actual / sizeof(struct kinfo_proc);
      return true;
    }
    if (errno != ENOMEM) {
      free(buf);
      return false;
    }
  }
  free(buf);
  return false;
}

/* Returns 1 if found, 0 if confirmed absent, -1 on sysctl/size/pid mismatch error. */
static int read_kinfo_pid(pid_t pid, struct kinfo_proc *proc) {
  int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
  size_t size = sizeof(*proc);
  if (sysctl(mib, 4, proc, &size, NULL, 0) != 0) {
    return (errno == ESRCH) ? 0 : -1;
  }
  if (size == 0) return 0;
  if (size == sizeof(*proc) && proc->kp_proc.p_pid == pid) return 1;
  return -1;
}

static bool is_char_device(const char *path, dev_t *dev) {
  struct stat sb;
  if (stat(path, &sb) != 0 || !S_ISCHR(sb.st_mode)) return false;
  *dev = sb.st_rdev;
  return true;
}

static bool has_dotdot_segment(const char *s) {
  const char *p = s;
  while (*p != '\0') {
    if (p[0] == '.' && p[1] == '.' && (p[2] == '/' || p[2] == '\0')) {
      return true;
    }
    while (*p != '\0' && *p != '/') p++;
    while (*p == '/') p++;
  }
  return false;
}

/*
 * adv_cmds ps/ps.c addelem_tty(): "/dev/ttys001", "ttys001", "s001" and "co".
 * Hardened: strictly confined to /dev/ (no traversal, no arbitrary paths) so
 * resolve_tty can never stat a TCC-protected or FUSE directory.
 */
static bool resolve_tty(const char *elem, dev_t *dev) {
  if (elem[0] == '\0' || has_dotdot_segment(elem)) return false;
  char path[MAX_TTY_LEN + 32];
  if (elem[0] == '/') {
    const size_t dev_prefix_len = strlen(_PATH_DEV);
    if (strncmp(elem, _PATH_DEV, dev_prefix_len) != 0 || elem[dev_prefix_len] == '\0') {
      return false;
    }
    if (strlcpy(path, elem, sizeof(path)) >= sizeof(path)) return false;
  } else if (strcmp(elem, "co") == 0) {
    if (strlcpy(path, _PATH_CONSOLE, sizeof(path)) >= sizeof(path)) return false;
  } else {
    int n = snprintf(path, sizeof(path), "%s%s", _PATH_DEV, elem);
    if (n <= 0 || (size_t)n >= sizeof(path)) return false;
    const size_t tty_prefix_len = strlen(_PATH_TTY);
    bool literal = strncmp(path, _PATH_TTY, tty_prefix_len) == 0 || strcmp(path, _PATH_CONSOLE) == 0;
    if (!literal) {
      char tty_path[MAX_TTY_LEN + 32];
      int tn = snprintf(tty_path, sizeof(tty_path), "%s%s", _PATH_TTY, elem);
      if (tn > 0 && (size_t)tn < sizeof(tty_path) && is_char_device(tty_path, dev)) {
        return true;
      }
    }
  }
  return access(path, F_OK) == 0 && is_char_device(path, dev);
}

/* ---- Request handlers ---- */

static bool begin_response(worker_state_t *st, uint8_t status, uint32_t req_id) {
  st->resp.len = 0;
  uint8_t prefix[4 + HEADER_BYTES];
  memset(prefix, 0, sizeof(prefix));
  prefix[4] = PROTO_VERSION;
  prefix[5] = status;
  write_u32_be(prefix + 6, req_id);
  return buf_append(&st->resp, prefix, sizeof(prefix));
}

static bool finish_and_send_response(worker_state_t *st) {
  if (st->resp.len < 4u + HEADER_BYTES) return false;
  size_t payload_len = st->resp.len - 4u;
  if (payload_len > MAX_RESP_PAYLOAD) return false;
  write_u32_be(st->resp.data, (uint32_t)payload_len);
  return write_exact(STDOUT_FILENO, st->resp.data, st->resp.len);
}

static bool send_simple_response(worker_state_t *st, uint8_t status, uint32_t req_id) {
  return begin_response(st, status, req_id) && finish_and_send_response(st);
}

static bool handle_read_table(
    worker_state_t *st, uint32_t req_id, const uint8_t *body, size_t body_len) {
  size_t pos = 0;
  if (body_len < 3u) return send_simple_response(st, STATUS_ERROR, req_id);
  uint8_t qflags = body[pos++];
  bool include_command = (qflags & QFLAG_INCLUDE_COMMAND) != 0;
  bool select_pids = (qflags & QFLAG_SELECT_PIDS) != 0;
  bool select_tty = (qflags & QFLAG_SELECT_TTY) != 0;
  if (select_pids && select_tty) return send_simple_response(st, STATUS_ERROR, req_id);

  uint16_t ctype_len = read_u16_be(body + pos);
  pos += 2u;
  if (ctype_len > MAX_CTYPE_LEN || pos + ctype_len > body_len) {
    return send_simple_response(st, STATUS_ERROR, req_id);
  }
  char ctype[MAX_CTYPE_LEN + 1];
  if (ctype_len == 0) {
    strcpy(ctype, "C");
  } else {
    if (memchr(body + pos, '\0', ctype_len) != NULL) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    memcpy(ctype, body + pos, ctype_len);
    ctype[ctype_len] = '\0';
  }
  pos += ctype_len;

  struct kinfo_proc *procs = NULL;
  size_t proc_count = 0;

  if (select_pids) {
    if (pos + 4u > body_len) return send_simple_response(st, STATUS_ERROR, req_id);
    uint32_t pid_count = read_u32_be(body + pos);
    pos += 4u;
    if (pid_count > MAX_PIDS_PER_REQ || pos + (size_t)pid_count * 4u != body_len) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    if (pid_count > 0) {
      procs = (struct kinfo_proc *)malloc((size_t)pid_count * sizeof(struct kinfo_proc));
      if (!procs) return send_simple_response(st, STATUS_ERROR, req_id);
      for (uint32_t i = 0; i < pid_count; i++) {
        int32_t pid = read_i32_be(body + pos + (size_t)i * 4u);
        if (pid <= 0) {
          free(procs);
          return send_simple_response(st, STATUS_ERROR, req_id);
        }
        bool dup = false;
        for (size_t j = 0; j < proc_count; j++) {
          if (procs[j].kp_proc.p_pid == (pid_t)pid) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        struct kinfo_proc one;
        int found = read_kinfo_pid((pid_t)pid, &one);
        if (found < 0) {
          free(procs);
          return send_simple_response(st, STATUS_ERROR, req_id);
        }
        if (found > 0) {
          procs[proc_count++] = one;
        }
      }
    }
  } else if (select_tty) {
    if (pos + 2u > body_len) return send_simple_response(st, STATUS_ERROR, req_id);
    uint16_t tty_len = read_u16_be(body + pos);
    pos += 2u;
    if (tty_len > MAX_TTY_LEN || pos + tty_len != body_len) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    if (memchr(body + pos, '\0', tty_len) != NULL) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    char tty[MAX_TTY_LEN + 1];
    memcpy(tty, body + pos, tty_len);
    tty[tty_len] = '\0';
    dev_t dev = 0;
    if (!resolve_tty(tty, &dev)) {
      return send_simple_response(st, STATUS_NOT_FOUND, req_id);
    }
    if (!read_kinfo_list(KERN_PROC_TTY, (int)dev, &procs, &proc_count)) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
  } else {
    if (pos != body_len) return send_simple_response(st, STATUS_ERROR, req_id);
    if (!read_kinfo_list(KERN_PROC_ALL, 0, &procs, &proc_count)) {
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
  }

  locale_t prev_locale = (locale_t)0;
  if (include_command) {
    if (!ensure_args_buf(st)) {
      free(procs);
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    locale_t loc = get_ctype_locale(st, ctype);
    if (loc == (locale_t)0) {
      free(procs);
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
    prev_locale = uselocale(loc);
    if (prev_locale == (locale_t)0) {
      free(procs);
      return send_simple_response(st, STATUS_ERROR, req_id);
    }
  }

  bool ok = begin_response(st, STATUS_OK, req_id);
  size_t row_count_offset = st->resp.len;
  ok = ok && buf_append_u32(&st->resp, 0u);

  uint32_t emitted = 0;
  for (size_t i = 0; ok && i < proc_count; i++) {
    const struct kinfo_proc *p = &procs[i];
    if (p->kp_proc.p_pid <= 0) continue;

    size_t comm_len = strnlen(p->kp_proc.p_comm, sizeof(p->kp_proc.p_comm));
    const char *cmd_ptr = NULL;
    size_t cmd_len = 0;
    bool cmd_incomplete = false;
    char comm_fallback[sizeof(p->kp_proc.p_comm) + 3u];

    if (include_command) {
      const char *raw_ptr = NULL;
      size_t raw_len = 0;
      if (p->kp_proc.p_stat == SZOMB) {
        raw_ptr = "<defunct>";
        raw_len = 9u;
      } else if (!read_process_args(
                     p->kp_proc.p_pid, st->args_buf, st->args_cap, false, &raw_ptr, &raw_len)) {
        comm_fallback[0] = '(';
        memcpy(comm_fallback + 1, p->kp_proc.p_comm, comm_len);
        comm_fallback[comm_len + 1] = ')';
        comm_fallback[comm_len + 2] = '\0';
        cmd_ptr = comm_fallback;
        cmd_len = comm_len + 2u;
        cmd_incomplete = true;
      }
      if (!cmd_incomplete) {
        if (!vis_command(st, raw_ptr, raw_len, &cmd_ptr, &cmd_len)) {
          comm_fallback[0] = '(';
          memcpy(comm_fallback + 1, p->kp_proc.p_comm, comm_len);
          comm_fallback[comm_len + 1] = ')';
          comm_fallback[comm_len + 2] = '\0';
          cmd_ptr = comm_fallback;
          cmd_len = comm_len + 2u;
          cmd_incomplete = true;
        }
      }
    }

    uint8_t row_flags = 0;
    if ((p->kp_eproc.e_flag & EPROC_SLEADER) != 0) row_flags |= RFLAG_SESSION_LEADER;
    if (include_command) row_flags |= RFLAG_HAS_COMMAND;
    if (cmd_incomplete) row_flags |= RFLAG_COMMAND_INCOMPLETE;

    uint8_t fixed[44];
    write_i32_be(fixed + 0, (int32_t)p->kp_proc.p_pid);
    write_i32_be(fixed + 4, (int32_t)p->kp_eproc.e_ppid);
    write_i32_be(fixed + 8, (int32_t)p->kp_eproc.e_pgid);
    write_i32_be(fixed + 12, (int32_t)p->kp_eproc.e_tpgid);
    write_i32_be(fixed + 16, (int32_t)p->kp_eproc.e_tdev);
    fixed[20] = (uint8_t)p->kp_proc.p_stat;
    fixed[21] = (uint8_t)(int8_t)p->kp_proc.p_nice;
    fixed[22] = row_flags;
    fixed[23] = 0u;
    write_u32_be(fixed + 24, (uint32_t)p->kp_proc.p_flag);
    write_u32_be(fixed + 28, (uint32_t)p->kp_eproc.e_ucred.cr_uid);
    write_i64_be(fixed + 32, (int64_t)p->kp_proc.p_starttime.tv_sec);
    write_i32_be(fixed + 40, (int32_t)p->kp_proc.p_starttime.tv_usec);

    uint8_t comm_len_be[2];
    write_u16_be(comm_len_be, (uint16_t)comm_len);
    ok = ok && buf_append(&st->resp, fixed, sizeof(fixed));
    ok = ok && buf_append(&st->resp, comm_len_be, sizeof(comm_len_be));
    ok = ok && buf_append(&st->resp, p->kp_proc.p_comm, comm_len);
    if (include_command) {
      ok = ok && buf_append_u32(&st->resp, (uint32_t)cmd_len);
      ok = ok && buf_append(&st->resp, cmd_ptr, cmd_len);
    }
    emitted++;
  }

  if (include_command) {
    uselocale(prev_locale);
  }
  free(procs);

  if (!ok) return send_simple_response(st, STATUS_ERROR, req_id);
  write_u32_be(st->resp.data + row_count_offset, emitted);
  return finish_and_send_response(st);
}

static bool handle_read_path(
    worker_state_t *st, uint32_t req_id, bool is_cwd, const uint8_t *body, size_t body_len) {
  if (body_len != 4u) return send_simple_response(st, STATUS_ERROR, req_id);
  int32_t pid = read_i32_be(body);
  if (pid <= 0) return send_simple_response(st, STATUS_NOT_FOUND, req_id);

  if (is_cwd) {
    struct proc_vnodepathinfo vnode;
    int size = proc_pidinfo((pid_t)pid, PROC_PIDVNODEPATHINFO, 0, &vnode, (int)sizeof(vnode));
    if (size != (int)sizeof(vnode) || vnode.pvi_cdir.vip_path[0] == '\0') {
      return send_simple_response(st, STATUS_NOT_FOUND, req_id);
    }
    size_t len = strnlen(vnode.pvi_cdir.vip_path, sizeof(vnode.pvi_cdir.vip_path));
    return begin_response(st, STATUS_OK, req_id) && buf_append_u32(&st->resp, (uint32_t)len) &&
           buf_append(&st->resp, vnode.pvi_cdir.vip_path, len) && finish_and_send_response(st);
  }

  char path[PROC_PIDPATHINFO_MAXSIZE];
  int length = proc_pidpath((pid_t)pid, path, (uint32_t)sizeof(path));
  if (length <= 0 || (size_t)length >= sizeof(path)) {
    return send_simple_response(st, STATUS_NOT_FOUND, req_id);
  }
  return begin_response(st, STATUS_OK, req_id) && buf_append_u32(&st->resp, (uint32_t)length) &&
         buf_append(&st->resp, path, (size_t)length) && finish_and_send_response(st);
}

static bool handle_read_argv(
    worker_state_t *st, uint32_t req_id, const uint8_t *body, size_t body_len) {
  if (body_len != 4u) return send_simple_response(st, STATUS_ERROR, req_id);
  int32_t pid = read_i32_be(body);
  if (pid <= 0) return send_simple_response(st, STATUS_NOT_FOUND, req_id);
  if (!ensure_args_buf(st)) return send_simple_response(st, STATUS_ERROR, req_id);
  const char *argv_ptr = NULL;
  size_t argv_len = 0;
  if (!read_process_args(
          (pid_t)pid, st->args_buf, st->args_cap, true, &argv_ptr, &argv_len) ||
      argv_len == 0 || argv_len > st->args_cap) {
    return send_simple_response(st, STATUS_NOT_FOUND, req_id);
  }
  return begin_response(st, STATUS_OK, req_id) &&
         buf_append_u32(&st->resp, (uint32_t)argv_len) &&
         buf_append(&st->resp, argv_ptr, argv_len) &&
         finish_and_send_response(st);
}

static bool handle_ping(worker_state_t *st, uint32_t req_id, size_t body_len) {
  if (body_len != 0u) return send_simple_response(st, STATUS_ERROR, req_id);
  return begin_response(st, STATUS_OK, req_id) &&
         buf_append_u32(&st->resp, (uint32_t)sizeof(struct kinfo_proc)) &&
         finish_and_send_response(st);
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--version") == 0) {
    fputs("orca-process-query 1\n", stdout);
    return 0;
  }
  if (argc != 1) {
    return 2;
  }

  signal(SIGPIPE, SIG_IGN);

  worker_state_t st;
  memset(&st, 0, sizeof(st));

  uint8_t *req_buf = NULL;
  size_t req_cap = 0;
  int exit_code = 0;

  for (;;) {
    uint8_t len_be[4];
    int r = read_exact(STDIN_FILENO, len_be, sizeof(len_be), true);
    if (r == 0) break;
    if (r < 0) {
      exit_code = 1;
      break;
    }
    uint32_t payload_len = read_u32_be(len_be);
    if (payload_len < HEADER_BYTES || payload_len > MAX_REQ_PAYLOAD) {
      exit_code = 1;
      break;
    }
    if (payload_len > req_cap) {
      uint8_t *grown = (uint8_t *)realloc(req_buf, payload_len);
      if (!grown) {
        exit_code = 1;
        break;
      }
      req_buf = grown;
      req_cap = payload_len;
    }
    if (read_exact(STDIN_FILENO, req_buf, payload_len, false) != 1) {
      exit_code = 1;
      break;
    }
    uint8_t version = req_buf[0];
    uint8_t op = req_buf[1];
    uint32_t req_id = read_u32_be(req_buf + 2);
    const uint8_t *body = req_buf + HEADER_BYTES;
    size_t body_len = payload_len - HEADER_BYTES;

    if (version != PROTO_VERSION) {
      if (!send_simple_response(&st, STATUS_ERROR, req_id)) {
        exit_code = 1;
        break;
      }
      continue;
    }

    bool ok = false;
    switch (op) {
      case OP_READ_TABLE:
        ok = handle_read_table(&st, req_id, body, body_len);
        break;
      case OP_READ_CWD:
        ok = handle_read_path(&st, req_id, true, body, body_len);
        break;
      case OP_READ_PATH:
        ok = handle_read_path(&st, req_id, false, body, body_len);
        break;
      case OP_PING:
        ok = handle_ping(&st, req_id, body_len);
        break;
      case OP_READ_ARGV:
        ok = handle_read_argv(&st, req_id, body, body_len);
        break;
      default:
        ok = send_simple_response(&st, STATUS_ERROR, req_id);
        break;
    }
    if (!ok) {
      exit_code = 1;
      break;
    }
  }

  free(req_buf);
  worker_state_destroy(&st);
  return exit_code;
}
