#define _POSIX_C_SOURCE 200809L
#include "x11-clipboard-publisher.h"
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

typedef void GtkClipboard;
typedef void GtkSelectionData;
typedef void *GdkAtom;
typedef char gchar;
typedef struct { char *target; unsigned int flags; unsigned int info; } GtkTargetEntry;

static struct {
    void (*allow_backends)(const char *);
    int (*init)(int *, char ***);
    GdkAtom (*atom)(const char *);
    GtkClipboard *(*clipboard)(GdkAtom);
    int (*set_data)(GtkClipboard *, const GtkTargetEntry *, unsigned int,
                    void (*)(GtkClipboard *, GtkSelectionData *, unsigned int, void *),
                    void (*)(GtkClipboard *, void *), void *);
    GdkAtom (*target)(GtkSelectionData *);
    void (*set_selection)(GtkSelectionData *, GdkAtom, int, const unsigned char *, int);
    gchar *(*wait_for_text)(GtkClipboard *);
    GtkSelectionData *(*wait_for_contents)(GtkClipboard *, GdkAtom);
    const unsigned char *(*data_with_length)(GtkSelectionData *, int *);
    void (*selection_free)(GtkSelectionData *);
    void (*glib_free)(void *);
    void *(*display)(void);
    void (*sync)(void *);
    void (*main)(void);
    void (*quit)(void);
    unsigned int (*main_level)(void);
} gtk;

static const unsigned char *contents;
static size_t contents_length;
static bool owned;

static void get_data(GtkClipboard *clipboard, GtkSelectionData *selection,
                     unsigned int info, void *data) {
    (void)clipboard; (void)info; (void)data;
    gtk.set_selection(selection, gtk.target(selection), 8, contents, (int)contents_length);
}

static void clear_data(GtkClipboard *clipboard, void *data) {
    (void)clipboard; (void)data;
    owned = false;
    if (gtk.main_level() > 0) gtk.quit();
}

static int load_gtk(void) {
    void *library = dlopen("libgtk-3.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!library) return -1;
#define LOAD(member, symbol) do { gtk.member = dlsym(library, symbol); if (!gtk.member) return -1; } while (0)
    LOAD(allow_backends, "gdk_set_allowed_backends");
    LOAD(init, "gtk_init_check");
    LOAD(atom, "gdk_atom_intern_static_string");
    LOAD(clipboard, "gtk_clipboard_get");
    LOAD(set_data, "gtk_clipboard_set_with_data");
    LOAD(target, "gtk_selection_data_get_target");
    LOAD(set_selection, "gtk_selection_data_set");
    LOAD(wait_for_text, "gtk_clipboard_wait_for_text");
    LOAD(wait_for_contents, "gtk_clipboard_wait_for_contents");
    LOAD(data_with_length, "gtk_selection_data_get_data_with_length");
    LOAD(selection_free, "gtk_selection_data_free");
    LOAD(display, "gdk_display_get_default");
    LOAD(sync, "gdk_display_sync");
    LOAD(main, "gtk_main");
    LOAD(quit, "gtk_main_quit");
    LOAD(main_level, "gtk_main_level");
#undef LOAD
    void *glib = dlopen("libglib-2.0.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!glib) return -1;
    gtk.glib_free = dlsym(glib, "g_free");
    return gtk.glib_free ? 0 : -1;
}

static int init_gtk_x11(void) {
    const char *display = getenv("DISPLAY");
    if (!display || !display[0]) return 78;
    if (setenv("GDK_BACKEND", "x11", 1) < 0) return 69;
    if (load_gtk() < 0) {
        const char *reason = dlerror();
        fprintf(stderr, "X11 clipboard helper could not load GTK: %s\n", reason ? reason : "unknown");
        return 69;
    }
    gtk.allow_backends("x11");
    if (!gtk.init(NULL, NULL)) {
        fprintf(stderr, "X11 clipboard helper could not open display %s\n", display);
        return 69;
    }
    return 0;
}

static int write_all(int fd, const unsigned char *data, size_t length) {
    size_t offset = 0;
    while (offset < length) {
        ssize_t count = write(fd, data + offset, length - offset);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) return -1;
        offset += (size_t)count;
    }
    return 0;
}

int publish_x11_selection(const unsigned char *text, size_t length, int primary) {
    const char *display = getenv("DISPLAY");
    if (!display || !display[0]) return 78;
    int ready[2];
    if (pipe(ready) < 0) return 71;
    pid_t pid = fork();
    if (pid < 0) { close(ready[0]); close(ready[1]); return 71; }
    if (pid > 0) {
        close(ready[1]);
        char ack = 0;
        ssize_t count;
        do { count = read(ready[0], &ack, 1); } while (count < 0 && errno == EINTR);
        close(ready[0]);
        if (count == 1 && ack == 1) return 0;
        // The owner died before acknowledging; report how, since it has no other diagnostics channel.
        int status;
        if (waitpid(pid, &status, 0) == pid) {
            if (WIFEXITED(status))
                fprintf(stderr, "X11 clipboard owner exited with status %d\n", WEXITSTATUS(status));
            else if (WIFSIGNALED(status))
                fprintf(stderr, "X11 clipboard owner was killed by signal %d\n", WTERMSIG(status));
        }
        return 71;
    }
    close(ready[0]);
    signal(SIGHUP, SIG_IGN);
    // Initialize GTK only in the detached owner: its threads cannot safely survive fork.
    alarm(2);
    if (setsid() < 0) _exit(71);
    int devnull = open("/dev/null", O_RDWR);
    if (devnull < 0) _exit(71);
    // Keep stderr until the acknowledgement so a failed GTK start still reaches the caller.
    for (int fd = 0; fd < 2; fd++) if (dup2(devnull, fd) < 0) _exit(71);
    if (chdir("/") < 0) _exit(69);
    if (init_gtk_x11() != 0) _exit(69);
    GtkClipboard *clipboard = gtk.clipboard(gtk.atom(primary ? "PRIMARY" : "CLIPBOARD"));
    GtkTargetEntry targets[] = {
        { "text/plain;charset=utf-8", 0, 0 },
        { "text/plain", 0, 0 },
        { "UTF8_STRING", 0, 0 }
    };
    contents = text;
    contents_length = length;
    owned = true;
    if (!clipboard || !gtk.set_data(clipboard, targets, 3, get_data, clear_data, NULL)) _exit(70);
    gtk.sync(gtk.display());
    if (dup2(devnull, 2) < 0) _exit(71);
    if (devnull > 2) close(devnull);
    if (write(ready[1], "\1", 1) != 1) _exit(71);
    close(ready[1]);
    alarm(0);
    if (owned) gtk.main();
    _exit(0);
}

int read_x11_selection(int primary, size_t max_length) {
    int status = init_gtk_x11();
    if (status != 0) return status;
    GtkClipboard *clipboard = gtk.clipboard(gtk.atom(primary ? "PRIMARY" : "CLIPBOARD"));
    if (!clipboard) return 70;
    // Prefer raw UTF8_STRING bytes; wait_for_text normalizes CRLF.
    GtkSelectionData *selection = gtk.wait_for_contents(clipboard, gtk.atom("UTF8_STRING"));
    if (selection) {
        int data_length = -1;
        const unsigned char *data = gtk.data_with_length(selection, &data_length);
        if (data_length >= 0) {
            int result = 0;
            if ((size_t)data_length > max_length) {
                result = 65;
            } else if (data_length > 0) {
                result = write_all(STDOUT_FILENO, data, (size_t)data_length) < 0 ? 70 : 0;
            }
            gtk.selection_free(selection);
            return result;
        }
        gtk.selection_free(selection);
    }
    gchar *content = gtk.wait_for_text(clipboard);
    if (!content) return 0;
    size_t length = strlen(content);
    if (length > max_length) {
        gtk.glib_free(content);
        return 65;
    }
    int result = write_all(STDOUT_FILENO, (const unsigned char *)content, length);
    gtk.glib_free(content);
    return result < 0 ? 70 : 0;
}
