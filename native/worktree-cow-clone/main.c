/*
 * orca-worktree-cow-clone: copy-on-write worktree & directory clone helper.
 *
 * Subcommands:
 *   probe <srcPath> <dstParentDir>
 *     Exit 0 ("apfs" or "reflink") if both paths share a CoW-capable volume;
 *     exit 10 (EX_UNSUPPORTED) otherwise.
 *
 *   clone-tree <srcPath> <dstPath>
 *     Atomically CoW-clone a file or directory tree without overwriting dstPath.
 *     Exit 0 on success, 10 if CoW unsupported, 11 if dstPath already exists.
 *
 *   clone-worktree <templateDir> <dstDir> <gitFileContent> <srcIndex> <dstIndex> [--hash-len 20|32]
 *     Validate srcIndex and reject initialized submodules BEFORE cloning, CoW-clone
 *     a clean, locked template worktree, write dstDir/.git, verify every index entry's
 *     cloned file metadata in parallel, patch index stat fields in place, recompute
 *     the index checksum, and atomically replace dstIndex.
 *     All-or-nothing: any failure after cloning removes dstDir before returning.
 *     Exit 0 on success, 10 if CoW unsupported, 11 if dstDir exists,
 *     12 if the index format, submodule state, or stat verification requires a Git fallback.
 */

#if defined(__linux__)
#define _GNU_SOURCE
#endif

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#include <stdio.h>
#include <sys/clonefile.h>
#include <sys/mount.h>
#include <sys/param.h>
#elif defined(__linux__)
#include <linux/fs.h>
#include <sys/ioctl.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#ifndef FICLONE
#define FICLONE _IOW(0x94, 9, int)
#endif
#ifndef RENAME_NOREPLACE
#define RENAME_NOREPLACE (1U << 0)
#endif
#ifndef BTRFS_SUPER_MAGIC
#define BTRFS_SUPER_MAGIC 0x9123683EU
#endif
#ifndef XFS_SUPER_MAGIC
#define XFS_SUPER_MAGIC 0x58465342U
#endif
#ifndef BCACHEFS_STATFS_MAGIC
#define BCACHEFS_STATFS_MAGIC 0xca451a4eU
#endif
#endif

enum {
  EX_OK = 0,
  EX_ERR = 1,
  EX_USAGE = 2,
  EX_UNSUPPORTED = 10,
  EX_EXISTS = 11,
  EX_INDEX_UNSUPPORTED = 12,
};

#define MAX_INDEX_BYTES (512UL * 1024UL * 1024UL)
#define MAX_WORKERS 8

static uint32_t read_be32(const uint8_t *p) {
  return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static uint16_t read_be16(const uint8_t *p) {
  return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void write_be32(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)((v >> 24) & 0xffU);
  p[1] = (uint8_t)((v >> 16) & 0xffU);
  p[2] = (uint8_t)((v >> 8) & 0xffU);
  p[3] = (uint8_t)(v & 0xffU);
}

static int write_all(int fd, const uint8_t *buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t w = write(fd, buf + off, len - off);
    if (w < 0) {
      if (errno == EINTR) {
        continue;
      }
      return -1;
    }
    if (w == 0) {
      errno = EIO;
      return -1;
    }
    off += (size_t)w;
  }
  return 0;
}

static int rm_tree_at(int parent_fd, const char *name) {
  struct stat st;
  if (fstatat(parent_fd, name, &st, AT_SYMLINK_NOFOLLOW) != 0) {
    return errno == ENOENT ? 0 : -1;
  }
#if defined(__APPLE__)
  /* Clear UF_IMMUTABLE on staged copies before unlink/rmdir without following symlinks. */
  if (!S_ISLNK(st.st_mode) && (st.st_flags & UF_IMMUTABLE) != 0) {
    int fflags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC;
    if (S_ISDIR(st.st_mode)) {
      fflags |= O_DIRECTORY;
    }
    int cfd = openat(parent_fd, name, fflags);
    if (cfd >= 0) {
      if (fchflags(cfd, st.st_flags & ~(uint32_t)UF_IMMUTABLE) != 0) {
        close(cfd);
        return -1;
      }
      close(cfd);
    }
  }
#endif
  if (!S_ISDIR(st.st_mode)) {
    return unlinkat(parent_fd, name, 0) == 0 || errno == ENOENT ? 0 : -1;
  }
  /* Ensure read-only cloned directories can be emptied and removed on rollback. */
  if ((st.st_mode & 0700U) != 0700U) {
    if (fchmodat(parent_fd, name, (st.st_mode & 0777U) | 0700U, 0) != 0) {
      return -1;
    }
  }
  int dfd = openat(parent_fd, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dfd < 0) {
    return errno == ENOENT ? 0 : -1;
  }
  DIR *dir = fdopendir(dfd);
  if (!dir) {
    close(dfd);
    return -1;
  }
  int rc = 0;
  for (;;) {
    errno = 0;
    struct dirent *ent = readdir(dir);
    if (!ent) {
      if (errno != 0) {
        rc = -1;
      }
      break;
    }
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
      continue;
    }
    if (rm_tree_at(dfd, ent->d_name) != 0) {
      rc = -1;
    }
  }
  closedir(dir);
  if (unlinkat(parent_fd, name, AT_REMOVEDIR) != 0 && errno != ENOENT) {
    rc = -1;
  }
  return rc;
}

static void rollback_stage_dir(const char *stage_path) {
  if (rm_tree_at(AT_FDCWD, stage_path) != 0) {
    fprintf(stderr, "orca-worktree-cow-clone: failed to remove stage dir %s\n", stage_path);
  }
}

static uint64_t stage_nonce(void) {
#if defined(__APPLE__)
  uint64_t v = 0;
  arc4random_buf(&v, sizeof(v));
  return v;
#else
  uint64_t v = 0;
  int rfd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
  if (rfd >= 0) {
    ssize_t r = read(rfd, &v, sizeof(v));
    close(rfd);
    if (r == (ssize_t)sizeof(v)) {
      return v;
    }
  }
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ((uint64_t)ts.tv_sec << 32) ^ (uint64_t)ts.tv_nsec ^ ((uint64_t)getpid() << 16);
#endif
}

static int rename_exclusive(const char *old_path, const char *new_path) {
#if defined(__APPLE__)
  return renamex_np(old_path, new_path, RENAME_EXCL);
#elif defined(__linux__)
  long rc = syscall(SYS_renameat2, AT_FDCWD, old_path, AT_FDCWD, new_path, RENAME_NOREPLACE);
  return rc == 0 ? 0 : -1;
#else
  (void)old_path;
  (void)new_path;
  errno = ENOSYS;
  return -1;
#endif
}

static int make_stage_path(const char *dst_path, char *out, size_t out_size) {
  int n = snprintf(out, out_size, "%s.orca-cow-stage.%ld.%llx", dst_path, (long)getpid(),
                   (unsigned long long)stage_nonce());
  return (n > 0 && (size_t)n < out_size) ? 0 : -1;
}

static int is_safe_index_path(const char *path) {
  if (!path || path[0] == '\0' || path[0] == '/') {
    return 0;
  }
  const char *p = path;
  while (*p != '\0') {
    const char *slash = strchr(p, '/');
    size_t seg_len = slash ? (size_t)(slash - p) : strlen(p);
    if (seg_len == 0) {
      return 0;
    }
    if (seg_len == 1 && p[0] == '.') {
      return 0;
    }
    if (seg_len == 2 && p[0] == '.' && p[1] == '.') {
      return 0;
    }
    if (seg_len == 4 && memcmp(p, ".git", 4) == 0) {
      return 0;
    }
    if (!slash) {
      break;
    }
    p = slash + 1;
  }
  return 1;
}

/* ---------------- Portable SHA-1 & SHA-256 (used on Linux; macOS uses CommonCrypto) ---------------- */

#if defined(__linux__)

static uint32_t rol32(uint32_t x, unsigned n) {
  return (x << n) | (x >> (32U - n));
}

static uint32_t ror32(uint32_t x, unsigned n) {
  return (x >> n) | (x << (32U - n));
}

static void sha1_block(uint32_t h[5], const uint8_t block[64]) {
  uint32_t w[80];
  for (int i = 0; i < 16; i++) {
    w[i] = read_be32(block + (size_t)i * 4);
  }
  for (int i = 16; i < 80; i++) {
    w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  }
  uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
  for (int i = 0; i < 80; i++) {
    uint32_t f, k;
    if (i < 20) {
      f = (b & c) | ((~b) & d);
      k = 0x5A827999U;
    } else if (i < 40) {
      f = b ^ c ^ d;
      k = 0x6ED9EBA1U;
    } else if (i < 60) {
      f = (b & c) | (b & d) | (c & d);
      k = 0x8F1BBCDCU;
    } else {
      f = b ^ c ^ d;
      k = 0xCA62C1D6U;
    }
    uint32_t temp = rol32(a, 5) + f + e + k + w[i];
    e = d;
    d = c;
    c = rol32(b, 30);
    b = a;
    a = temp;
  }
  h[0] += a;
  h[1] += b;
  h[2] += c;
  h[3] += d;
  h[4] += e;
}

static void compute_sha1(const uint8_t *data, size_t len, uint8_t out[20]) {
  uint32_t h[5] = {0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U};
  size_t off = 0;
  while (len - off >= 64) {
    sha1_block(h, data + off);
    off += 64;
  }
  uint8_t tail[128];
  memset(tail, 0, sizeof(tail));
  size_t rem = len - off;
  if (rem > 0) {
    memcpy(tail, data + off, rem);
  }
  tail[rem] = 0x80;
  size_t total = (rem < 56) ? 64 : 128;
  uint64_t bit_len = (uint64_t)len * 8ULL;
  for (int i = 0; i < 8; i++) {
    tail[total - 8 + (size_t)i] = (uint8_t)((bit_len >> (56 - i * 8)) & 0xffU);
  }
  sha1_block(h, tail);
  if (total == 128) {
    sha1_block(h, tail + 64);
  }
  for (int i = 0; i < 5; i++) {
    write_be32(out + (size_t)i * 4, h[i]);
  }
}

static const uint32_t SHA256_K[64] = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U,
    0xab1c5ed5U, 0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU,
    0x9bdc06a7U, 0xc19bf174U, 0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU,
    0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU, 0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U,
    0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U, 0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU,
    0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U, 0xa2bfe8a1U, 0xa81a664bU,
    0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U, 0x19a4c116U,
    0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
    0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U,
    0xc67178f2U};

static void sha256_block(uint32_t h[8], const uint8_t block[64]) {
  uint32_t w[64];
  for (int i = 0; i < 16; i++) {
    w[i] = read_be32(block + (size_t)i * 4);
  }
  for (int i = 16; i < 64; i++) {
    uint32_t s0 = ror32(w[i - 15], 7) ^ ror32(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = ror32(w[i - 2], 17) ^ ror32(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
  uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
  for (int i = 0; i < 64; i++) {
    uint32_t S1 = ror32(e, 6) ^ ror32(e, 11) ^ ror32(e, 25);
    uint32_t ch = (e & f) ^ ((~e) & g);
    uint32_t t1 = hh + S1 + ch + SHA256_K[i] + w[i];
    uint32_t S0 = ror32(a, 2) ^ ror32(a, 13) ^ ror32(a, 22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t t2 = S0 + maj;
    hh = g;
    g = f;
    f = e;
    e = d + t1;
    d = c;
    c = b;
    b = a;
    a = t1 + t2;
  }
  h[0] += a;
  h[1] += b;
  h[2] += c;
  h[3] += d;
  h[4] += e;
  h[5] += f;
  h[6] += g;
  h[7] += hh;
}

static void compute_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
  uint32_t h[8] = {0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
                   0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U};
  size_t off = 0;
  while (len - off >= 64) {
    sha256_block(h, data + off);
    off += 64;
  }
  uint8_t tail[128];
  memset(tail, 0, sizeof(tail));
  size_t rem = len - off;
  if (rem > 0) {
    memcpy(tail, data + off, rem);
  }
  tail[rem] = 0x80;
  size_t total = (rem < 56) ? 64 : 128;
  uint64_t bit_len = (uint64_t)len * 8ULL;
  for (int i = 0; i < 8; i++) {
    tail[total - 8 + (size_t)i] = (uint8_t)((bit_len >> (56 - i * 8)) & 0xffU);
  }
  sha256_block(h, tail);
  if (total == 128) {
    sha256_block(h, tail + 64);
  }
  for (int i = 0; i < 8; i++) {
    write_be32(out + (size_t)i * 4, h[i]);
  }
}

#endif /* __linux__ */

static void compute_index_hash(const uint8_t *data, size_t len, size_t hash_len, uint8_t *out) {
#if defined(__APPLE__)
  if (hash_len == 32) {
    CC_SHA256_CTX ctx;
    CC_SHA256_Init(&ctx);
    size_t off = 0;
    while (off < len) {
      size_t chunk = len - off;
      if (chunk > (size_t)UINT32_MAX) {
        chunk = (size_t)UINT32_MAX;
      }
      CC_SHA256_Update(&ctx, data + off, (CC_LONG)chunk);
      off += chunk;
    }
    CC_SHA256_Final(out, &ctx);
  } else {
    CC_SHA1_CTX ctx;
    CC_SHA1_Init(&ctx);
    size_t off = 0;
    while (off < len) {
      size_t chunk = len - off;
      if (chunk > (size_t)UINT32_MAX) {
        chunk = (size_t)UINT32_MAX;
      }
      CC_SHA1_Update(&ctx, data + off, (CC_LONG)chunk);
      off += chunk;
    }
    CC_SHA1_Final(out, &ctx);
  }
#elif defined(__linux__)
  if (hash_len == 32) {
    compute_sha256(data, len, out);
  } else {
    compute_sha1(data, len, out);
  }
#else
  (void)data;
  (void)len;
  (void)hash_len;
  (void)out;
#endif
}

/* ---------------- Platform CoW primitives ---------------- */

#if defined(__linux__)

static int linux_open_probe_file(const char *dir_path, int dirfd, const char *suffix) {
  int fd = -1;
#ifdef O_TMPFILE
  fd = open(dir_path, O_RDWR | O_TMPFILE | O_CLOEXEC, 0600);
  if (fd >= 0) {
    return fd;
  }
  if (errno != EOPNOTSUPP && errno != EISDIR && errno != ENOSYS && errno != EINVAL) {
    return -1;
  }
#else
  (void)dir_path;
#endif
  char name[128];
  unsigned long long nonce =
      ((unsigned long long)getpid() << 32) ^ (unsigned long long)(uintptr_t)&name ^
      (unsigned long long)time(NULL);
  int n = snprintf(name, sizeof(name), ".orca-cow-probe.%s.%llx", suffix, nonce);
  if (n <= 0 || (size_t)n >= sizeof(name)) {
    return -1;
  }
  fd = openat(dirfd, name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd >= 0) {
    /* Unlink immediately so even SIGKILL leaves no probe file behind. */
    (void)unlinkat(dirfd, name, 0);
  }
  return fd;
}

static int linux_probe_ficlone_works(const char *dst_parent) {
  int dirfd = open(dst_parent, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (dirfd < 0) {
    return 0;
  }
  int sfd = linux_open_probe_file(dst_parent, dirfd, "src");
  int dfd = sfd >= 0 ? linux_open_probe_file(dst_parent, dirfd, "dst") : -1;
  close(dirfd);
  if (sfd < 0 || dfd < 0) {
    if (sfd >= 0) close(sfd);
    if (dfd >= 0) close(dfd);
    return 0;
  }
  /* Write one block so FICLONE must share a real extent (catches XFS reflink=0). */
  uint8_t block[4096];
  memset(block, 0x5a, sizeof(block));
  int ok = 0;
  if (write_all(sfd, block, sizeof(block)) == 0 && ioctl(dfd, FICLONE, sfd) == 0) {
    ok = 1;
  }
  close(sfd);
  close(dfd);
  return ok;
}

#endif /* __linux__ */

static int cmd_probe(const char *src_path, const char *dst_parent) {
#if defined(__APPLE__)
  struct statfs s1, s2;
  if (statfs(src_path, &s1) != 0 || statfs(dst_parent, &s2) != 0) {
    return EX_UNSUPPORTED;
  }
  if (s1.f_fsid.val[0] == s2.f_fsid.val[0] && s1.f_fsid.val[1] == s2.f_fsid.val[1] &&
      strcmp(s1.f_fstypename, "apfs") == 0) {
    puts("apfs");
    return EX_OK;
  }
  return EX_UNSUPPORTED;
#elif defined(__linux__)
  struct stat st1, st2;
  struct statfs s1;
  if (stat(src_path, &st1) != 0 || stat(dst_parent, &st2) != 0 || statfs(src_path, &s1) != 0) {
    return EX_UNSUPPORTED;
  }
  if (st1.st_dev != st2.st_dev) {
    return EX_UNSUPPORTED;
  }
  uint32_t ftype = (uint32_t)s1.f_type;
  if (ftype != BTRFS_SUPER_MAGIC && ftype != XFS_SUPER_MAGIC && ftype != BCACHEFS_STATFS_MAGIC) {
    return EX_UNSUPPORTED;
  }
  /* Verify real FICLONE support so XFS reflink=0 mounts fail closed instead of caching a false hit. */
  if (!linux_probe_ficlone_works(dst_parent)) {
    return EX_UNSUPPORTED;
  }
  puts("reflink");
  return EX_OK;
#else
  (void)src_path;
  (void)dst_parent;
  return EX_UNSUPPORTED;
#endif
}

#if defined(__linux__)

static int linux_is_unsupported_clone_errno(int err) {
  return err == EOPNOTSUPP || err == ENOTSUP || err == EXDEV || err == EINVAL || err == ENOTTY ||
         err == EBADF;
}

static int linux_clone_file_at(int src_parent, const char *src_name, int dst_parent,
                               const char *dst_name) {
  int sfd = openat(src_parent, src_name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (sfd < 0) {
    return EX_ERR;
  }
  struct stat sst;
  if (fstat(sfd, &sst) != 0) {
    close(sfd);
    return EX_ERR;
  }
  int dfd = openat(dst_parent, dst_name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,
                   0600);
  if (dfd < 0) {
    int err = errno;
    close(sfd);
    return err == EEXIST ? EX_EXISTS : EX_ERR;
  }
  int rc = EX_OK;
  if (ioctl(dfd, FICLONE, sfd) != 0) {
    int err = errno;
    rc = linux_is_unsupported_clone_errno(err) ? EX_UNSUPPORTED : EX_ERR;
  } else if (fchmod(dfd, sst.st_mode & 0777U) != 0) {
    rc = EX_ERR;
  } else {
    struct timespec times[2];
    times[0].tv_sec = 0;
    times[0].tv_nsec = UTIME_OMIT;
    times[1] = sst.st_mtim;
    if (futimens(dfd, times) != 0) {
      rc = EX_ERR;
    }
  }
  if (close(dfd) != 0 && rc == EX_OK) {
    rc = EX_ERR;
  }
  close(sfd);
  if (rc != EX_OK) {
    (void)unlinkat(dst_parent, dst_name, 0);
  }
  return rc;
}

static int linux_clone_dir_contents(int src_fd, int dst_fd, int skip_root_dot_git) {
  int dup_fd = dup(src_fd);
  if (dup_fd < 0) {
    return EX_ERR;
  }
  DIR *dir = fdopendir(dup_fd);
  if (!dir) {
    close(dup_fd);
    return EX_ERR;
  }
  int rc = EX_OK;
  for (;;) {
    errno = 0;
    struct dirent *ent = readdir(dir);
    if (!ent) {
      if (errno != 0) {
        rc = EX_ERR;
      }
      break;
    }
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
      continue;
    }
    if (skip_root_dot_git && strcmp(ent->d_name, ".git") == 0) {
      continue;
    }
    struct stat st;
    if (fstatat(src_fd, ent->d_name, &st, AT_SYMLINK_NOFOLLOW) != 0) {
      rc = EX_ERR;
      break;
    }
    if (S_ISREG(st.st_mode)) {
      rc = linux_clone_file_at(src_fd, ent->d_name, dst_fd, ent->d_name);
      if (rc != EX_OK) {
        break;
      }
    } else if (S_ISLNK(st.st_mode)) {
      char linkbuf[PATH_MAX];
      ssize_t llen = readlinkat(src_fd, ent->d_name, linkbuf, sizeof(linkbuf) - 1);
      if (llen < 0 || (size_t)llen >= sizeof(linkbuf) - 1) {
        rc = EX_ERR;
        break;
      }
      linkbuf[llen] = '\0';
      if (symlinkat(linkbuf, dst_fd, ent->d_name) != 0) {
        rc = EX_ERR;
        break;
      }
    } else if (S_ISDIR(st.st_mode)) {
      /* Create with 0700 while populating so read-only (0555) source dirs succeed, then apply real mode. */
      if (mkdirat(dst_fd, ent->d_name, 0700) != 0) {
        rc = EX_ERR;
        break;
      }
      int csrc = openat(src_fd, ent->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      int cdst = openat(dst_fd, ent->d_name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
      if (csrc < 0 || cdst < 0) {
        if (csrc >= 0) close(csrc);
        if (cdst >= 0) close(cdst);
        rc = EX_ERR;
        break;
      }
      rc = linux_clone_dir_contents(csrc, cdst, 0);
      if (rc == EX_OK && fchmod(cdst, st.st_mode & 0777U) != 0) {
        rc = EX_ERR;
      }
      close(csrc);
      close(cdst);
      if (rc != EX_OK) {
        break;
      }
    } else {
      rc = EX_UNSUPPORTED;
      break;
    }
  }
  closedir(dir);
  return rc;
}

/*
 * Stage into a private sibling temp path and atomically publish with RENAME_NOREPLACE so:
 * - an existing target is never overwritten or deleted,
 * - a mid-clone kill/timeout never leaves a partial/zero-byte target visible at dst_path.
 */
static int linux_clone_tree_direct(const char *src_path, const struct stat *st,
                                   const char *dst_path, int skip_root_dot_git) {
  int rc = EX_OK;
  if (S_ISREG(st->st_mode)) {
    rc = linux_clone_file_at(AT_FDCWD, src_path, AT_FDCWD, dst_path);
  } else if (S_ISDIR(st->st_mode)) {
    if (mkdir(dst_path, 0700) != 0) {
      return errno == EEXIST ? EX_EXISTS : EX_ERR;
    }
    int sfd = open(src_path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    int dfd = open(dst_path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (sfd < 0 || dfd < 0) {
      if (sfd >= 0) close(sfd);
      if (dfd >= 0) close(dfd);
      rollback_stage_dir(dst_path);
      return EX_ERR;
    }
    rc = linux_clone_dir_contents(sfd, dfd, skip_root_dot_git);
    if (rc == EX_OK && fchmod(dfd, st->st_mode & 0777U) != 0) {
      rc = EX_ERR;
    }
    close(sfd);
    close(dfd);
  } else {
    return EX_UNSUPPORTED;
  }

  if (rc != EX_OK && rc != EX_EXISTS) {
    rollback_stage_dir(dst_path);
  }
  return rc;
}

static int linux_clone_tree(const char *src_path, const char *dst_path, int skip_root_dot_git,
                            const char *explicit_stage_dir) {
  struct stat st;
  if (lstat(src_path, &st) != 0) {
    return EX_ERR;
  }
  struct stat existing;
  if (lstat(dst_path, &existing) == 0) {
    return EX_EXISTS;
  }
  if (errno != ENOENT) {
    return EX_ERR;
  }

  char stage_path[PATH_MAX];
  if (explicit_stage_dir != NULL) {
    int sn = snprintf(stage_path, sizeof(stage_path), "%s", explicit_stage_dir);
    if (sn <= 0 || (size_t)sn >= sizeof(stage_path)) {
      return EX_ERR;
    }
  } else if (make_stage_path(dst_path, stage_path, sizeof(stage_path)) != 0) {
    return EX_ERR;
  }

  int rc = linux_clone_tree_direct(src_path, &st, stage_path, skip_root_dot_git);
  if (rc != EX_OK) {
    return rc;
  }
  if (rename_exclusive(stage_path, dst_path) != 0) {
    int err = errno;
    rollback_stage_dir(stage_path);
    return err == EEXIST ? EX_EXISTS : EX_ERR;
  }
  return EX_OK;
}

#endif /* __linux__ */

static int clone_tree_impl(const char *src_path, const char *dst_path, int skip_root_dot_git,
                           const char *explicit_stage_dir) {
#if defined(__APPLE__)
  (void)skip_root_dot_git;
  (void)explicit_stage_dir;
  if (clonefile(src_path, dst_path, CLONE_NOFOLLOW | CLONE_NOOWNERCOPY) != 0) {
    int err = errno;
    if (err == EEXIST) {
      return EX_EXISTS;
    }
    if (err == ENOTSUP || err == EXDEV || err == EINVAL) {
      return EX_UNSUPPORTED;
    }
    perror("clonefile");
    return EX_ERR;
  }
  return EX_OK;
#elif defined(__linux__)
  return linux_clone_tree(src_path, dst_path, skip_root_dot_git, explicit_stage_dir);
#else
  (void)src_path;
  (void)dst_path;
  (void)skip_root_dot_git;
  (void)explicit_stage_dir;
  return EX_UNSUPPORTED;
#endif
}

/* ---------------- Git Index Parsing, Pre-Validation & Stat Patching ---------------- */

typedef struct {
  size_t off;
  char *path;
  uint32_t mode;
  uint32_t expected_mtime_sec;
  uint32_t expected_mtime_nsec;
  uint32_t expected_size;
} IndexEntry;

typedef struct {
  uint8_t *buf;
  size_t len;
  size_t end;
  size_t hash_len;
  IndexEntry *entries;
  uint32_t count;
} ParsedIndex;

static void free_parsed_index(ParsedIndex *idx) {
  if (!idx) {
    return;
  }
  if (idx->entries) {
    for (uint32_t i = 0; i < idx->count; i++) {
      free(idx->entries[i].path);
    }
    free(idx->entries);
  }
  free(idx->buf);
  memset(idx, 0, sizeof(*idx));
}

static int parse_and_validate_index(const char *src_index, const char *template_dir,
                                    size_t hash_len, ParsedIndex *out) {
  memset(out, 0, sizeof(*out));
  int ifd = open(src_index, O_RDONLY | O_CLOEXEC);
  if (ifd < 0) {
    return EX_INDEX_UNSUPPORTED;
  }
  struct stat ist;
  if (fstat(ifd, &ist) != 0 || !S_ISREG(ist.st_mode) || ist.st_size < (off_t)(12 + hash_len) ||
      (uint64_t)ist.st_size > MAX_INDEX_BYTES) {
    close(ifd);
    return EX_INDEX_UNSUPPORTED;
  }
  size_t ilen = (size_t)ist.st_size;
  uint8_t *buf = malloc(ilen);
  if (!buf) {
    close(ifd);
    return EX_ERR;
  }
  size_t got = 0;
  while (got < ilen) {
    ssize_t r = read(ifd, buf + got, ilen - got);
    if (r < 0) {
      if (errno == EINTR) continue;
      free(buf);
      close(ifd);
      return EX_ERR;
    }
    if (r == 0) {
      free(buf);
      close(ifd);
      return EX_INDEX_UNSUPPORTED;
    }
    got += (size_t)r;
  }
  close(ifd);

  if (memcmp(buf, "DIRC", 4) != 0) {
    free(buf);
    return EX_INDEX_UNSUPPORTED;
  }
  uint32_t version = read_be32(buf + 4);
  uint32_t count = read_be32(buf + 8);
  if (version < 2 || version > 4) {
    free(buf);
    return EX_INDEX_UNSUPPORTED;
  }

  size_t end = ilen - hash_len;
  int src_zero_sum = 1;
  for (size_t i = end; i < ilen; i++) {
    if (buf[i] != 0) {
      src_zero_sum = 0;
      break;
    }
  }
  if (!src_zero_sum) {
    uint8_t expected_sum[32];
    compute_index_hash(buf, end, hash_len, expected_sum);
    if (memcmp(expected_sum, buf + end, hash_len) != 0) {
      free(buf);
      return EX_INDEX_UNSUPPORTED;
    }
  }
  size_t fixed_entry_len = 40 + hash_len + 2;
  if ((uint64_t)count > (uint64_t)(end - 12) / (fixed_entry_len + 1)) {
    free(buf);
    return EX_INDEX_UNSUPPORTED;
  }

  IndexEntry *entries = count > 0 ? calloc(count, sizeof(IndexEntry)) : NULL;
  if (count > 0 && !entries) {
    free(buf);
    return EX_ERR;
  }

  int tmpl_dirfd = -1;
  size_t pos = 12;
  char *prev_path = calloc(1, 1);
  size_t prev_len = 0;
  if (!prev_path) {
    free(entries);
    free(buf);
    return EX_ERR;
  }

  int parse_rc = EX_OK;
  uint32_t parsed = 0;
  for (uint32_t i = 0; i < count; i++) {
    if (pos + fixed_entry_len >= end) {
      parse_rc = EX_INDEX_UNSUPPORTED;
      break;
    }
    size_t entry_start = pos;
    uint32_t mtime_sec = read_be32(buf + pos + 8);
    uint32_t mtime_nsec = read_be32(buf + pos + 12);
    uint32_t mode = read_be32(buf + pos + 24);
    uint32_t size = read_be32(buf + pos + 36);
    uint16_t flags = read_be16(buf + pos + 40 + hash_len);
    if (((flags >> 12) & 3U) != 0 || (flags & 0x8000U) != 0) {
      parse_rc = EX_INDEX_UNSUPPORTED;
      break;
    }
    pos += fixed_entry_len;
    if (version >= 3 && (flags & 0x4000U) != 0) {
      if (pos + 2 >= end) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      uint16_t ext_flags = read_be16(buf + pos);
      if ((ext_flags & (0x4000U | 0x2000U)) != 0) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      pos += 2;
    }

    char *path = NULL;
    size_t path_len = 0;
    if (version == 4) {
      uint64_t strip = 0;
      uint8_t c = buf[pos++];
      strip = c & 0x7fU;
      int steps = 1;
      while ((c & 0x80U) != 0) {
        if (pos >= end || steps >= 10) {
          parse_rc = EX_INDEX_UNSUPPORTED;
          break;
        }
        c = buf[pos++];
        if (strip >= (((uint64_t)1 << 57) - 1)) {
          parse_rc = EX_INDEX_UNSUPPORTED;
          break;
        }
        strip = ((strip + 1) << 7) | (c & 0x7fU);
        steps++;
      }
      if (parse_rc != EX_OK || strip > prev_len) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      size_t keep = prev_len - (size_t)strip;
      size_t suffix_start = pos;
      while (pos < end && buf[pos] != 0) {
        pos++;
      }
      if (pos >= end) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      size_t suffix_len = pos - suffix_start;
      pos++; /* skip NUL */
      path_len = keep + suffix_len;
      path = malloc(path_len + 1);
      if (!path) {
        parse_rc = EX_ERR;
        break;
      }
      if (keep > 0) {
        memcpy(path, prev_path, keep);
      }
      if (suffix_len > 0) {
        memcpy(path + keep, buf + suffix_start, suffix_len);
      }
      path[path_len] = '\0';
    } else {
      size_t name_start = pos;
      while (pos < end && buf[pos] != 0) {
        pos++;
      }
      if (pos >= end) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      path_len = pos - name_start;
      path = malloc(path_len + 1);
      if (!path) {
        parse_rc = EX_ERR;
        break;
      }
      memcpy(path, buf + name_start, path_len + 1);
      size_t entry_len = (pos - entry_start) + 1;
      size_t padded = (entry_len + 7U) & ~(size_t)7U;
      if (entry_start + padded > end) {
        free(path);
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      pos = entry_start + padded;
    }

    if (!is_safe_index_path(path)) {
      free(path);
      parse_rc = EX_INDEX_UNSUPPORTED;
      break;
    }

    /*
     * Gitlinks (submodules): an empty submodule placeholder dir is safe to clone,
     * but an initialized submodule contains `<path>/.git` pointing into the template's
     * gitdir. Reject initialized submodules before cloning anything.
     */
    if ((mode & 0170000U) == 0160000U) {
      if (tmpl_dirfd < 0) {
        tmpl_dirfd = open(template_dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (tmpl_dirfd < 0) {
          free(path);
          parse_rc = EX_INDEX_UNSUPPORTED;
          break;
        }
      }
      char sub_git[PATH_MAX];
      int sn = snprintf(sub_git, sizeof(sub_git), "%s/.git", path);
      struct stat subst;
      if (sn < 0 || (size_t)sn >= sizeof(sub_git) ||
          fstatat(tmpl_dirfd, sub_git, &subst, AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT) {
        free(path);
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
    }

    free(prev_path);
    prev_path = strdup(path);
    if (!prev_path) {
      free(path);
      parse_rc = EX_ERR;
      break;
    }
    prev_len = path_len;

    entries[i].off = entry_start;
    entries[i].path = path;
    entries[i].mode = mode;
    entries[i].expected_mtime_sec = mtime_sec;
    entries[i].expected_mtime_nsec = mtime_nsec;
    entries[i].expected_size = size;
    parsed++;
  }
  free(prev_path);
  if (tmpl_dirfd >= 0) {
    close(tmpl_dirfd);
  }

  /* Validate trailing extensions BEFORE cloning anything. */
  if (parse_rc == EX_OK) {
    while (pos < end) {
      if (end - pos < 8) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      const uint8_t *sig = buf + pos;
      uint32_t ext_len = read_be32(buf + pos + 4);
      pos += 8;
      if ((size_t)ext_len > end - pos) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      if (sig[0] < 'A' || sig[0] > 'Z') {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      if (memcmp(sig, "UNTR", 4) == 0 || memcmp(sig, "FSMN", 4) == 0) {
        parse_rc = EX_INDEX_UNSUPPORTED;
        break;
      }
      pos += ext_len;
    }
  }

  if (parse_rc != EX_OK) {
    for (uint32_t i = 0; i < parsed; i++) {
      free(entries[i].path);
    }
    free(entries);
    free(buf);
    return parse_rc;
  }

  out->buf = buf;
  out->len = ilen;
  out->end = end;
  out->hash_len = hash_len;
  out->entries = entries;
  out->count = count;
  return EX_OK;
}

typedef struct {
  int dirfd;
  uint8_t *buf;
  IndexEntry *entries;
  size_t start;
  size_t end;
  size_t hash_len;
  int mismatch;
} StatWorkerArgs;

static void *stat_worker(void *arg) {
  StatWorkerArgs *w = (StatWorkerArgs *)arg;
  for (size_t i = w->start; i < w->end; i++) {
    IndexEntry *e = &w->entries[i];
    uint32_t ftype = e->mode & 0170000U;
    if (ftype == 0160000U) {
      continue;
    }
    struct stat st;
    if (fstatat(w->dirfd, e->path, &st, AT_SYMLINK_NOFOLLOW) != 0) {
      w->mismatch = 1;
      return NULL;
    }
#if defined(__APPLE__)
    if ((st.st_flags & UF_IMMUTABLE) != 0) {
      w->mismatch = 1;
      return NULL;
    }
#endif
    if (ftype == 0100000U) {
      if (!S_ISREG(st.st_mode)) {
        w->mismatch = 1;
        return NULL;
      }
      int want_exec = (e->mode & 0111U) != 0;
      int got_exec = (st.st_mode & 0111U) != 0;
      if (want_exec != got_exec || (uint32_t)st.st_size != e->expected_size) {
        w->mismatch = 1;
        return NULL;
      }
#if defined(__APPLE__)
      uint32_t got_msec = (uint32_t)st.st_mtimespec.tv_sec;
      uint32_t got_mnsec = (uint32_t)st.st_mtimespec.tv_nsec;
      uint32_t got_csec = (uint32_t)st.st_ctimespec.tv_sec;
      uint32_t got_cnsec = (uint32_t)st.st_ctimespec.tv_nsec;
#else
      uint32_t got_msec = (uint32_t)st.st_mtim.tv_sec;
      uint32_t got_mnsec = (uint32_t)st.st_mtim.tv_nsec;
      uint32_t got_csec = (uint32_t)st.st_ctim.tv_sec;
      uint32_t got_cnsec = (uint32_t)st.st_ctim.tv_nsec;
#endif
      if (got_msec != e->expected_mtime_sec || got_mnsec != e->expected_mtime_nsec) {
        w->mismatch = 1;
        return NULL;
      }
      uint8_t *p = w->buf + e->off;
      write_be32(p + 0, got_csec);
      write_be32(p + 4, got_cnsec);
      write_be32(p + 8, got_msec);
      write_be32(p + 12, got_mnsec);
      write_be32(p + 16, (uint32_t)st.st_dev);
      write_be32(p + 20, (uint32_t)st.st_ino);
      write_be32(p + 28, (uint32_t)st.st_uid);
      write_be32(p + 32, (uint32_t)st.st_gid);
      write_be32(p + 36, (uint32_t)st.st_size);
    } else if (ftype == 0120000U) {
      if (!S_ISLNK(st.st_mode) || st.st_size < 0 || (uint32_t)st.st_size != e->expected_size ||
          (size_t)st.st_size > PATH_MAX) {
        w->mismatch = 1;
        return NULL;
      }
      /* Verify symlink target bytes cryptographically against the index blob OID. */
      char linkbuf[PATH_MAX + 64];
      int hdr_len = snprintf(linkbuf, 64, "blob %zu", (size_t)st.st_size);
      if (hdr_len <= 0 || hdr_len >= 63) {
        w->mismatch = 1;
        return NULL;
      }
      size_t prefix_len = (size_t)hdr_len + 1;
      ssize_t rlen = readlinkat(w->dirfd, e->path, linkbuf + prefix_len, PATH_MAX);
      if (rlen < 0 || (size_t)rlen != (size_t)st.st_size) {
        w->mismatch = 1;
        return NULL;
      }
      uint8_t got_oid[32];
      compute_index_hash((const uint8_t *)linkbuf, prefix_len + (size_t)rlen, w->hash_len, got_oid);
      if (memcmp(got_oid, w->buf + e->off + 40, w->hash_len) != 0) {
        w->mismatch = 1;
        return NULL;
      }
#if defined(__APPLE__)
      uint32_t got_msec = (uint32_t)st.st_mtimespec.tv_sec;
      uint32_t got_mnsec = (uint32_t)st.st_mtimespec.tv_nsec;
      uint32_t got_csec = (uint32_t)st.st_ctimespec.tv_sec;
      uint32_t got_cnsec = (uint32_t)st.st_ctimespec.tv_nsec;
#else
      uint32_t got_msec = (uint32_t)st.st_mtim.tv_sec;
      uint32_t got_mnsec = (uint32_t)st.st_mtim.tv_nsec;
      uint32_t got_csec = (uint32_t)st.st_ctim.tv_sec;
      uint32_t got_cnsec = (uint32_t)st.st_ctim.tv_nsec;
#endif
      uint8_t *p = w->buf + e->off;
      write_be32(p + 0, got_csec);
      write_be32(p + 4, got_cnsec);
      write_be32(p + 8, got_msec);
      write_be32(p + 12, got_mnsec);
      write_be32(p + 16, (uint32_t)st.st_dev);
      write_be32(p + 20, (uint32_t)st.st_ino);
      write_be32(p + 28, (uint32_t)st.st_uid);
      write_be32(p + 32, (uint32_t)st.st_gid);
      write_be32(p + 36, (uint32_t)st.st_size);
    } else {
      w->mismatch = 1;
      return NULL;
    }
  }
  return NULL;
}

static int apply_stat_patch_and_write_index(int dst_dirfd, ParsedIndex *idx,
                                            const char *dst_index) {
  int mismatch = 0;
  if (idx->count > 0) {
    long ncpu = sysconf(_SC_NPROCESSORS_ONLN);
    int nthreads = ncpu > 0 ? (int)ncpu : 4;
    if (nthreads > MAX_WORKERS) nthreads = MAX_WORKERS;
    if (idx->count < 256) nthreads = 1;

    pthread_t threads[MAX_WORKERS];
    int thread_active[MAX_WORKERS] = {0};
    StatWorkerArgs wargs[MAX_WORKERS];
    size_t chunk = (idx->count + (size_t)nthreads - 1) / (size_t)nthreads;
    for (int t = 0; t < nthreads; t++) {
      size_t start = (size_t)t * chunk;
      if (start >= idx->count) {
        break;
      }
      size_t stop = start + chunk;
      if (stop > idx->count) stop = idx->count;
      wargs[t].dirfd = dst_dirfd;
      wargs[t].buf = idx->buf;
      wargs[t].entries = idx->entries;
      wargs[t].start = start;
      wargs[t].end = stop;
      wargs[t].hash_len = idx->hash_len;
      wargs[t].mismatch = 0;
      if (nthreads == 1) {
        stat_worker(&wargs[t]);
        if (wargs[t].mismatch) mismatch = 1;
      } else if (pthread_create(&threads[t], NULL, stat_worker, &wargs[t]) == 0) {
        thread_active[t] = 1;
      } else {
        stat_worker(&wargs[t]);
        if (wargs[t].mismatch) mismatch = 1;
      }
    }
    for (int t = 0; t < nthreads; t++) {
      if (thread_active[t]) {
        pthread_join(threads[t], NULL);
        if (wargs[t].mismatch) mismatch = 1;
      }
    }
  }

  if (mismatch) {
    return EX_INDEX_UNSUPPORTED;
  }

  int zero_sum = 1;
  for (size_t i = idx->end; i < idx->len; i++) {
    if (idx->buf[i] != 0) {
      zero_sum = 0;
      break;
    }
  }
  if (!zero_sum) {
    compute_index_hash(idx->buf, idx->end, idx->hash_len, idx->buf + idx->end);
  }

  /* Follow Git's index.lock protocol so an existing lock holder is never bypassed. */
  char lock_path[PATH_MAX];
  int n = snprintf(lock_path, sizeof(lock_path), "%s.lock", dst_index);
  if (n < 0 || (size_t)n >= sizeof(lock_path)) {
    return EX_ERR;
  }
  int ofd = open(lock_path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (ofd < 0) {
    return EX_ERR;
  }
  int wrc = write_all(ofd, idx->buf, idx->len);
  int crc = close(ofd);
  if (wrc != 0 || crc != 0) {
    (void)unlink(lock_path);
    return EX_ERR;
  }
  if (rename(lock_path, dst_index) != 0) {
    (void)unlink(lock_path);
    return EX_ERR;
  }
  return EX_OK;
}

static int cmd_clone_worktree(const char *template_dir, const char *dst_dir,
                              const char *git_file_content, const char *src_index,
                              const char *dst_index, size_t hash_len,
                              const char *explicit_stage_dir) {
  /* Refuse immediately if dst_dir already exists before doing any work. */
  struct stat existing;
  if (lstat(dst_dir, &existing) == 0) {
    return EX_EXISTS;
  }
  if (errno != ENOENT) {
    return EX_ERR;
  }

  /* Validate the index and submodule state BEFORE cloning any files. */
  ParsedIndex idx;
  int parse_rc = parse_and_validate_index(src_index, template_dir, hash_len, &idx);
  if (parse_rc != EX_OK) {
    return parse_rc;
  }

  /*
   * Stage into a private sibling directory, rewrite `.git`, verify and patch the index
   * BEFORE publishing atomically to `dst_dir` via RENAME_EXCL / RENAME_NOREPLACE.
   * Thus `dst_dir` never exists with the template's `.git`, even under SIGKILL.
   */
  char stage_dir[PATH_MAX];
  if (explicit_stage_dir != NULL) {
    int sn = snprintf(stage_dir, sizeof(stage_dir), "%s", explicit_stage_dir);
    if (sn <= 0 || (size_t)sn >= sizeof(stage_dir)) {
      free_parsed_index(&idx);
      return EX_ERR;
    }
  } else if (make_stage_path(dst_dir, stage_dir, sizeof(stage_dir)) != 0) {
    free_parsed_index(&idx);
    return EX_ERR;
  }

#if defined(__linux__)
  struct stat tpl_st;
  if (lstat(template_dir, &tpl_st) != 0 || !S_ISDIR(tpl_st.st_mode)) {
    free_parsed_index(&idx);
    return EX_ERR;
  }
  /* Stage directly into stage_dir so Linux never creates a nested secondary staging directory. */
  int rc = linux_clone_tree_direct(template_dir, &tpl_st, stage_dir, 1);
#else
  int rc = clone_tree_impl(template_dir, stage_dir, 1, NULL);
#endif
  if (rc != EX_OK) {
    free_parsed_index(&idx);
    return rc == EX_EXISTS ? EX_ERR : rc;
  }

  int dirfd = open(stage_dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dirfd < 0) {
    free_parsed_index(&idx);
    rollback_stage_dir(stage_dir);
    return EX_ERR;
  }

  /* Replace the template's .git pointer inside the private stage. */
  if (unlinkat(dirfd, ".git", 0) != 0 && errno != ENOENT) {
    close(dirfd);
    free_parsed_index(&idx);
    rollback_stage_dir(stage_dir);
    return EX_ERR;
  }
  int gfd = openat(dirfd, ".git", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (gfd < 0) {
    close(dirfd);
    free_parsed_index(&idx);
    rollback_stage_dir(stage_dir);
    return EX_ERR;
  }
  int gwrc = write_all(gfd, (const uint8_t *)git_file_content, strlen(git_file_content));
  int gcrc = close(gfd);
  if (gwrc != 0 || gcrc != 0) {
    close(dirfd);
    free_parsed_index(&idx);
    rollback_stage_dir(stage_dir);
    return EX_ERR;
  }

  /* Patch stat fields inside stage_dir (rename within the same parent preserves every inode/stat). */
  int prc = apply_stat_patch_and_write_index(dirfd, &idx, dst_index);
  close(dirfd);
  free_parsed_index(&idx);
  if (prc != EX_OK) {
    rollback_stage_dir(stage_dir);
    return prc;
  }

  if (rename_exclusive(stage_dir, dst_dir) != 0) {
    int err = errno;
    rollback_stage_dir(stage_dir);
    (void)unlink(dst_index);
    return err == EEXIST ? EX_EXISTS : EX_ERR;
  }
  return EX_OK;
}

#if defined(__APPLE__)
// Keep the verified directory open through openat. Node has no Darwin directory-relative open.
static int cmd_project_agents_md(const char *root, const char *expected) {
#if defined(O_NOFOLLOW_ANY)
  if (root[0] != '/') return EX_ERR;
  int dir = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC);
  if (dir < 0) return EX_ERR;
  int rc = EX_ERR;
  int file = -1;
  struct stat st, child;
  struct statfs volume;
  char identity[128];
  char bytes[32768];
  if (fstat(dir, &st) || !S_ISDIR(st.st_mode) || !st.st_ino || !st.st_dev ||
      st.st_birthtimespec.tv_sec <= 0 || fstatfs(dir, &volume) || !(volume.f_flags & MNT_LOCAL))
    goto done;
  int n = snprintf(identity, sizeof(identity), "mac1-%u-%llu-%lld-%ld", (unsigned)st.st_dev,
                   (unsigned long long)st.st_ino, (long long)st.st_birthtimespec.tv_sec,
                   st.st_birthtimespec.tv_nsec);
  if (n <= 0 || (size_t)n >= sizeof(identity)) goto done;
  if (!strcmp(expected, "probe")) {
    if (puts(identity) >= 0 && !fflush(stdout)) rc = EX_OK;
    goto done;
  }
  if (strcmp(expected, identity)) goto done;
  file = openat(dir, "AGENTS.md", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | O_NOCTTY);
  if (file < 0 || fstat(file, &child) || !S_ISREG(child.st_mode) || !child.st_ino ||
      child.st_dev != st.st_dev) goto done;
  ssize_t count = read(file, bytes, sizeof(bytes));
  if (count >= 0 && fwrite(bytes, 1, (size_t)count, stdout) == (size_t)count && !fflush(stdout))
    rc = EX_OK;
done:
  if (file >= 0) close(file);
  close(dir);
  return rc;
#else
  (void)root;
  (void)expected;
  return EX_ERR;
#endif
}
#endif

int main(int argc, char **argv) {
#if defined(__APPLE__)
  if (argc == 4 && strcmp(argv[1], "project-agents-md") == 0)
    return cmd_project_agents_md(argv[2], argv[3]);
#endif
  if (argc < 2) {
    return EX_USAGE;
  }
  if (strcmp(argv[1], "probe") == 0) {
    if (argc != 4) return EX_USAGE;
    return cmd_probe(argv[2], argv[3]);
  }
  if (strcmp(argv[1], "clone-tree") == 0) {
    if (argc != 4 && argc != 6) return EX_USAGE;
    const char *explicit_stage_dir = NULL;
    if (argc == 6) {
      if (strcmp(argv[4], "--stage-dir") != 0 || argv[5][0] == '\0') return EX_USAGE;
      explicit_stage_dir = argv[5];
    }
    return clone_tree_impl(argv[2], argv[3], 0, explicit_stage_dir);
  }
  if (strcmp(argv[1], "clone-worktree") == 0) {
    if (argc < 7 || ((argc - 7) % 2) != 0) return EX_USAGE;
    size_t hash_len = 20;
    const char *explicit_stage_dir = NULL;
    for (int i = 7; i < argc; i += 2) {
      if (strcmp(argv[i], "--hash-len") == 0) {
        if (strcmp(argv[i + 1], "32") == 0) {
          hash_len = 32;
        } else if (strcmp(argv[i + 1], "20") == 0) {
          hash_len = 20;
        } else {
          return EX_USAGE;
        }
      } else if (strcmp(argv[i], "--stage-dir") == 0) {
        if (argv[i + 1][0] == '\0') return EX_USAGE;
        explicit_stage_dir = argv[i + 1];
      } else {
        return EX_USAGE;
      }
    }
    return cmd_clone_worktree(argv[2], argv[3], argv[4], argv[5], argv[6], hash_len,
                              explicit_stage_dir);
  }
  return EX_USAGE;
}
