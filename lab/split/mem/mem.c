// LAB ONLY: what glibc and SQLite say about their memory, and the forced hand-back.
#define _GNU_SOURCE
#include <malloc.h>
#include <stddef.h>
#include <link.h>
#include <stdio.h>
typedef void *E; typedef void *V; typedef void *I;
extern int napi_get_cb_info(E, I, size_t *, V *, V *, void **);
extern int napi_get_value_string_utf8(E, V, char *, size_t, size_t *);
extern int napi_create_double(E, double, V *);
extern int napi_create_function(E, const char *, size_t, V (*)(E, I), void *, V *);
extern int napi_set_named_property(E, V, const char *, V);
static V num(E e, double d) { V v; napi_create_double(e, d, &v); return v; }
static V info(E e, I i) {
  size_t n = 1; V a[1]; char p[512]; napi_get_cb_info(e, i, &n, a, 0, 0); napi_get_value_string_utf8(e, a[0], p, sizeof p, &n);
  FILE *f = fopen(p, "w"); if (f) { malloc_info(0, f); fclose(f); } return num(e, f != 0);
}
static V trim(E e, I i) { return num(e, malloc_trim(0)); }
static int first(struct dl_phdr_info *i, size_t s, void *d) { *(size_t *)d = i->dlpi_addr; return 1; }
// node keeps both to itself, so the lab reads their addresses from the program file: /tmp/orca-mem/sqlite
static size_t at(int line) {
  FILE *f = fopen("/tmp/orca-mem/sqlite", "r"); char s[64] = ""; if (!f) return 0;
  for (int i = 0; i <= line; i++) if (!fgets(s, sizeof s, f)) s[0] = 0;
  fclose(f); size_t to = 0, base = 0; // by hand: strtoull would need a newer glibc than the host's
  for (char *c = s; *c > ' '; c++) to = to * 16 + (*c <= '9' ? *c - '0' : *c - 'a' + 10);
  dl_iterate_phdr(first, &base); return to ? base + to : 0;
}
static V sqlite(E e, I i) { size_t f = at(0); return num(e, f ? (double)((long long (*)(void))f)() : -1); }
// SQLite counts its memory only when told to before it is first used (sqlite3Config.bMemstat, its first field).
static V count(E e, I i) { int *c = (int *)at(1); if (c) *c = 1; return num(e, c != 0); }
__attribute__((visibility("default"))) V napi_register_module_v1(E e, V x) {
  V f; napi_create_function(e, "info", 4, info, 0, &f); napi_set_named_property(e, x, "info", f);
  napi_create_function(e, "trim", 4, trim, 0, &f); napi_set_named_property(e, x, "trim", f);
  napi_create_function(e, "count", 5, count, 0, &f); napi_set_named_property(e, x, "count", f);
  napi_create_function(e, "sqlite", 6, sqlite, 0, &f); napi_set_named_property(e, x, "sqlite", f); return x;
}
