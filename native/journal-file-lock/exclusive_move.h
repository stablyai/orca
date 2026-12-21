/* Versioned exclusive non-replacing move mode for journal-file-lock. */
#ifndef ORCA_JOURNAL_FILE_LOCK_EXCLUSIVE_MOVE_H
#define ORCA_JOURNAL_FILE_LOCK_EXCLUSIVE_MOVE_H
#define EXCLUSIVE_MOVE_MAX_PATHS 32

static int parse_move_index(const char **cursor, int limit, int *out) {
  const char *p = *cursor;
  if (*p < '0' || *p > '9') return 0;
  unsigned long v = 0;
  for (; *p >= '0' && *p <= '9'; p++) { if (v > 1000UL) return 0; v = v * 10UL + (unsigned long)(*p - '0'); }
  if (v >= (unsigned long)limit) return 0;
  *out = (int)v; *cursor = p; return 1;
}
static int parse_move_command(int num_paths, int *from_idx, int *to_idx) {
  char line[64];
  if (!fgets(line, sizeof line, stdin)) return 0;
  size_t len = strlen(line);
  if (len == 0 || line[len - 1] != '\n' || strncmp(line, "move ", 5) != 0) return -1;
  const char *p = line + 5;
  if (!parse_move_index(&p, num_paths, from_idx) || *p++ != ' ' ||
      !parse_move_index(&p, num_paths, to_idx) || *from_idx == *to_idx) return -1;
  return (strcmp(p, "\n") == 0 || strcmp(p, "\r\n") == 0) ? 1 : -1;
}
static int reply_line(const char *line) { return puts(line) != EOF && fflush(stdout) == 0; }

#ifdef _WIN32
#include <stdlib.h>
static wchar_t *normalize_win_local_path(const wchar_t *src) {
  if (!src) return NULL;
  const wchar_t *b = wcsncmp(src, L"\\\\?\\", 4) == 0 ? src + 4 : src;
  int drv = (b[0] >= L'A' && b[0] <= L'Z') || (b[0] >= L'a' && b[0] <= L'z');
  size_t len = drv ? wcslen(b) : 0;
  if (!drv || b[1] != L':' || (b[2] != L'\\' && b[2] != L'/') || len < 4 || len + 4 >= 32767) return NULL;
  wchar_t *out = (wchar_t *)calloc(len + 5, sizeof(wchar_t));
  if (!out) return NULL;
  wmemcpy(out, L"\\\\?\\", 4); out[4] = b[0]; out[5] = L':'; out[6] = L'\\';
  size_t w = 7;
  for (const wchar_t *p = b + 3; *p != L'\0'; ) {
    const wchar_t *seg = p; while (*p != L'\0' && *p != L'\\' && *p != L'/') p++;
    size_t n = (size_t)(p - seg);
    if (n == 0 || (n == 1 && seg[0] == L'.') || (n == 2 && seg[0] == L'.' && seg[1] == L'.')) { free(out); return NULL; }
    wmemcpy(out + w, seg, n); w += n;
    if (*p != L'\0') { if (*++p == L'\0') { free(out); return NULL; } out[w++] = L'\\'; }
  }
  return out;
}
static const char *win_move_error_line(DWORD e) {
  switch (e) {
    case ERROR_ALREADY_EXISTS: case ERROR_FILE_EXISTS: return "err occupied EEXIST";
    case ERROR_SHARING_VIOLATION: return "err busy SHARING_VIOLATION";
    case ERROR_LOCK_VIOLATION: return "err busy LOCK_VIOLATION";
    case ERROR_DELETE_PENDING: return "err busy DELETE_PENDING";
    case ERROR_BUSY: case ERROR_USER_MAPPED_FILE: return "err busy EBUSY";
    case ERROR_ACCESS_DENIED: return "err busy ACCESS_DENIED";
    case ERROR_NOT_SAME_DEVICE: return "err unsupported EXDEV";
    case ERROR_NOT_SUPPORTED: case ERROR_INVALID_FUNCTION: return "err unsupported ENOTSUP";
    case ERROR_CALL_NOT_IMPLEMENTED: return "err unsupported ENOSYS";
    case ERROR_FILE_NOT_FOUND: case ERROR_PATH_NOT_FOUND: return "err other ENOENT";
    case ERROR_INVALID_PARAMETER: return "err other EINVAL";
    default: return "err other other";
  }
}
static int win_same_id(const BY_HANDLE_FILE_INFORMATION *a, const BY_HANDLE_FILE_INFORMATION *b) {
  return a->dwVolumeSerialNumber == b->dwVolumeSerialNumber && a->nFileIndexHigh == b->nFileIndexHigh && a->nFileIndexLow == b->nFileIndexLow;
}
static int win_lock_valid(HANDLE lock, const wchar_t *path, const BY_HANDLE_FILE_INFORMATION *info) {
  const DWORD bad = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT;
  BY_HANDLE_FILE_INFORMATION hc, nc;
  if (!GetFileInformationByHandle(lock, &hc) || (hc.dwFileAttributes & bad) || hc.nNumberOfLinks != 1 || !win_same_id(&hc, info)) return 0;
  HANDLE n = CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (n == INVALID_HANDLE_VALUE) return 0;
  int ok = GetFileInformationByHandle(n, &nc) && !(nc.dwFileAttributes & bad) && nc.nNumberOfLinks == 1 && win_same_id(&nc, info);
  return CloseHandle(n) && ok;
}
static DWORD win_check_source(const wchar_t *path, const BY_HANDLE_FILE_INFORMATION *info) {
  const DWORD bad = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE;
  DWORD attr = GetFileAttributesW(path);
  if (attr == INVALID_FILE_ATTRIBUTES) return GetLastError();
  if (attr & bad) return ERROR_INVALID_PARAMETER;
  HANDLE h = CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (h == INVALID_HANDLE_VALUE) return GetLastError();
  BY_HANDLE_FILE_INFORMATION cur;
  DWORD r = !GetFileInformationByHandle(h, &cur) ? GetLastError() : ((cur.dwFileAttributes & bad) || GetFileType(h) != FILE_TYPE_DISK || win_same_id(&cur, info)) ? ERROR_INVALID_PARAMETER : 0;
  return (!CloseHandle(h) && r == 0) ? GetLastError() : r;
}
static DWORD win_check_parent(const wchar_t *path, const wchar_t *lock_vol, DWORD lock_serial) {
  const wchar_t *slash = wcsrchr(path, L'\\');
  if (!slash || slash < path + 6) return ERROR_INVALID_PARAMETER;
  size_t plen = slash == path + 6 ? 7 : (size_t)(slash - path);
  wchar_t *par = (wchar_t *)calloc(plen + 1, sizeof(wchar_t)), *fin = (wchar_t *)calloc(32768, sizeof(wchar_t));
  if (!par || !fin) { free(par); free(fin); return ERROR_OUTOFMEMORY; }
  wmemcpy(par, path, plen);
  HANDLE d = CreateFileW(par, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  free(par);
  if (d == INVALID_HANDLE_VALUE) { DWORD e = GetLastError(); free(fin); return e; }
  BY_HANDLE_FILE_INFORMATION di; wchar_t pvol[MAX_PATH];
  DWORD flen = GetFinalPathNameByHandleW(d, fin, 32768, FILE_NAME_NORMALIZED), r = 0;
  if (flen == 0 || flen >= 32768 || !GetFileInformationByHandle(d, &di) || !GetVolumePathNameW(fin, pvol, MAX_PATH))
    r = flen >= 32768 ? ERROR_INSUFFICIENT_BUFFER : GetLastError();
  else if (!(di.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) r = ERROR_DIRECTORY;
  else if (wcsncmp(fin, L"\\\\?\\UNC\\", 8) == 0 || di.dwVolumeSerialNumber != lock_serial || _wcsicmp(pvol, lock_vol) != 0) r = ERROR_NOT_SAME_DEVICE;
  if (!CloseHandle(d) && r == 0) r = GetLastError();
  free(fin); return r;
}
static int run_exclusive_move_v1(int argc, wchar_t **argv) {
  int num_paths = argc - 3;
  if (num_paths < 2 || num_paths > EXCLUSIVE_MOVE_MAX_PATHS) return 2;
  wchar_t *norm_lock = normalize_win_local_path(argv[2]), *norm_paths[EXCLUSIVE_MOVE_MAX_PATHS] = {0};
  int valid = norm_lock != NULL;
  for (int i = 0; valid && i < num_paths; i++) valid = (norm_paths[i] = normalize_win_local_path(argv[3 + i])) != NULL;
  int status = valid ? 0 : 2;
  if (!valid) goto cleanup_paths;
  HANDLE lock = CreateFileW(norm_lock, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (lock == INVALID_HANDLE_VALUE) {
    DWORD e = GetLastError();
    int busy = e == ERROR_SHARING_VIOLATION || e == ERROR_LOCK_VIOLATION || e == ERROR_DELETE_PENDING || e == ERROR_BUSY || e == ERROR_USER_MAPPED_FILE;
    status = busy ? fail_windows("lock", e, 6) : fail_windows("open", e, 3); goto cleanup_paths;
  }
  BY_HANDLE_FILE_INFORMATION info; wchar_t fs[32], vol[MAX_PATH], *fin = (wchar_t *)calloc(32768, sizeof(wchar_t));
  DWORD flen = fin ? GetFinalPathNameByHandleW(lock, fin, 32768, FILE_NAME_NORMALIZED) : 0;
  if (!fin || flen == 0 || flen >= 32768 || !GetFileInformationByHandle(lock, &info) ||
      !GetVolumePathNameW(fin, vol, MAX_PATH) || !GetVolumeInformationByHandleW(lock, NULL, 0, NULL, NULL, NULL, fs, 32)) {
    DWORD e = (!fin || flen >= 32768) ? ERROR_INSUFFICIENT_BUFFER : GetLastError();
    free(fin); CloseHandle(lock); status = fail_windows("stat", e, 3); goto cleanup_paths;
  }
  int unc = wcsncmp(fin, L"\\\\?\\UNC\\", 8) == 0; free(fin);
  if (unc || !win_lock_valid(lock, norm_lock, &info) || GetDriveTypeW(vol) != DRIVE_FIXED || wcscmp(fs, L"NTFS") != 0) { CloseHandle(lock); status = 4; goto cleanup_paths; }
  if (!reply_line("ready exclusive-move-v1")) status = 5;
  for (int from = 0, to = 0, cmd; status == 0 && (cmd = parse_move_command(num_paths, &from, &to)) != 0; ) {
    if (cmd < 0 || !win_lock_valid(lock, norm_lock, &info)) { (void)reply_line("err other EINVAL"); status = cmd < 0 ? 2 : 4; break; }
    DWORD e = win_check_source(norm_paths[from], &info);
    if (!e) e = win_check_parent(norm_paths[from], vol, info.dwVolumeSerialNumber);
    if (!e) e = win_check_parent(norm_paths[to], vol, info.dwVolumeSerialNumber);
    const char *res = e ? win_move_error_line(e) : (MoveFileExW(norm_paths[from], norm_paths[to], 0) ? "ok" : win_move_error_line(GetLastError()));
    if (!reply_line(res)) { status = 5; break; }
  }
  if (!CloseHandle(lock) && status == 0) status = fail_windows("close", GetLastError(), 5);
cleanup_paths:
  free(norm_lock);
  for (int i = 0; i < num_paths; i++) free(norm_paths[i]);
  return status;
}
#else
#include <sys/file.h>
#ifdef __linux__
#include <sys/syscall.h>
#ifndef RENAME_NOREPLACE
#define RENAME_NOREPLACE (1U << 0)
#endif
#endif
static int is_valid_posix_path(const char *path) {
  if (!path || path[0] != '/' || strlen(path) < 2 || strlen(path) >= PATH_MAX) return 0;
  for (const char *p = path + 1; *p != '\0'; ) {
    const char *seg = p; while (*p != '\0' && *p != '/') p++;
    size_t n = (size_t)(p - seg);
    if ((n == 1 && seg[0] == '.') || (n == 2 && seg[0] == '.' && seg[1] == '.')) return 0;
    if (*p == '/') p++;
  }
  return 1;
}
static int exclusive_rename_posix(const char *from, const char *to) {
#if defined(__APPLE__)
  return renamex_np(from, to, RENAME_EXCL);
#elif defined(__linux__) && defined(SYS_renameat2)
  return syscall(SYS_renameat2, AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE) == 0 ? 0 : -1;
#else
  (void)from; (void)to; errno = ENOSYS; return -1;
#endif
}
static const char *posix_move_error_line(int e) {
  switch (e) {
    case EEXIST: return "err occupied EEXIST";
    case EBUSY: return "err busy EBUSY";
#if defined(EWOULDBLOCK) && EWOULDBLOCK != EAGAIN
    case EWOULDBLOCK:
#endif
    case EAGAIN: return "err busy EAGAIN";
    case EACCES: return "err busy EACCES";
    case EPERM: return "err busy EPERM";
    case EXDEV: return "err unsupported EXDEV";
    case ENOSYS: return "err unsupported ENOSYS";
#if defined(EOPNOTSUPP) && EOPNOTSUPP != ENOTSUP
    case EOPNOTSUPP:
#endif
    case ENOTSUP: return "err unsupported ENOTSUP";
    case EINVAL: return "err unsupported EINVAL";
    case ENOENT: return "err other ENOENT";
    default: return "err other other";
  }
}
static int posix_lock_valid(int fd, const char *path, const struct stat *info) {
  struct stat f, n;
  return fstat(fd, &f) == 0 && lstat(path, &n) == 0 && S_ISREG(f.st_mode) && f.st_nlink == 1 &&
         S_ISREG(n.st_mode) && n.st_nlink == 1 && f.st_dev == info->st_dev &&
         f.st_ino == info->st_ino && n.st_dev == info->st_dev && n.st_ino == info->st_ino;
}
static int posix_check_parent(const char *path, dev_t lock_dev) {
  char copy[PATH_MAX]; size_t len = strlen(path); struct stat st;
  if (len == 0 || len >= sizeof copy) return EINVAL;
  memcpy(copy, path, len + 1);
  if (stat(dirname(copy), &st) != 0) return errno;
  return S_ISDIR(st.st_mode) ? (st.st_dev == lock_dev ? 0 : EXDEV) : ENOTDIR;
}
static int run_exclusive_move_v1(int argc, char **argv) {
  int num_paths = argc - 3;
  if (num_paths < 2 || num_paths > EXCLUSIVE_MOVE_MAX_PATHS || !is_valid_posix_path(argv[2])) return 2;
  for (int i = 0; i < num_paths; i++) if (!is_valid_posix_path(argv[3 + i])) return 2;
  int fd = open(argv[2], O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (fd < 0) return fail_errno("open", errno, 3);
  struct statfs volume;
  if (fstatfs(fd, &volume) != 0) { int e = errno; close(fd); return fail_errno("stat", e, 3); }
#ifdef __APPLE__
  int local = strcmp(volume.f_fstypename, "apfs") == 0 || strcmp(volume.f_fstypename, "hfs") == 0;
#else
  int local = volume.f_type == 0xef53 || volume.f_type == 0x58465342 || volume.f_type == 0x9123683e || volume.f_type == 0x2fc12fc1;
#endif
  if (!local) { close(fd); return 4; }
  if (flock(fd, LOCK_EX | LOCK_NB) != 0) { int e = errno; close(fd); return fail_errno("lock", (e == EWOULDBLOCK || e == EAGAIN) ? EBUSY : e, 6); }
  struct stat info, named;
  if (fstat(fd, &info) != 0 || lstat(argv[2], &named) != 0) { int e = errno; close(fd); return fail_errno("stat", e, 3); }
  if (!posix_lock_valid(fd, argv[2], &info)) { close(fd); return 4; }
  int status = reply_line("ready exclusive-move-v1") ? 0 : 5;
  for (int from = 0, to = 0, cmd; status == 0 && (cmd = parse_move_command(num_paths, &from, &to)) != 0; ) {
    if (cmd < 0 || !posix_lock_valid(fd, argv[2], &info)) { (void)reply_line("err other EINVAL"); status = cmd < 0 ? 2 : 4; break; }
    const char *src = argv[3 + from], *dst = argv[3 + to], *res = NULL;
    struct stat src_st;
    if (lstat(src, &src_st) != 0) res = posix_move_error_line(errno);
    else if (!S_ISREG(src_st.st_mode) || (src_st.st_dev == info.st_dev && src_st.st_ino == info.st_ino)) res = "err other EINVAL";
    else {
      int pe = posix_check_parent(src, info.st_dev);
      if (!pe) pe = posix_check_parent(dst, info.st_dev);
      res = pe ? posix_move_error_line(pe) : (exclusive_rename_posix(src, dst) == 0 ? "ok" : posix_move_error_line(errno));
    }
    if (!reply_line(res)) { status = 5; break; }
  }
  return (close(fd) != 0 && status == 0) ? fail_errno("close", errno, 5) : status;
}
#endif
#endif
