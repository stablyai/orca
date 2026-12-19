#define _POSIX_C_SOURCE 200809L
#include <wayland-client.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include "x11-clipboard-publisher.h"

#define MAX_TEXT_BYTES (16 * 1024 * 1024)
#define MAX_TRANSFERS 8
#define MAX_OFFERS 8
#define TRANSFER_TIMEOUT_MS 2000
#define OFFER_MIME_COUNT 3

enum { SELECTION_CLIPBOARD = 0, SELECTION_PRIMARY = 1 };

static const char *const PREFERRED_MIMES[OFFER_MIME_COUNT] = {
    "text/plain;charset=utf-8", "text/plain", "UTF8_STRING"
};

// Load the desktop's Wayland library without introducing a build-time target-library dependency.
static struct {
    struct wl_display *(*connect)(const char *);
    void (*disconnect)(struct wl_display *);
    int (*roundtrip)(struct wl_display *);
    int (*get_fd)(struct wl_display *);
    int (*prepare_read)(struct wl_display *);
    void (*cancel_read)(struct wl_display *);
    int (*read_events)(struct wl_display *);
    int (*dispatch_pending)(struct wl_display *);
    int (*flush)(struct wl_display *);
    struct wl_proxy *(*construct)(struct wl_proxy *, uint32_t, union wl_argument *,
                                 const struct wl_interface *, uint32_t);
    void (*marshal)(struct wl_proxy *, uint32_t, union wl_argument *);
    int (*listen)(struct wl_proxy *, void (**)(void), void *);
    void (*destroy)(struct wl_proxy *);
    const struct wl_interface *registry_interface;
    const struct wl_interface *seat_interface;
} api;

static struct wl_interface manager_interface, source_interface, device_interface, offer_interface;
static const struct wl_interface *manager_source_types[] = { &source_interface };
static const struct wl_interface *manager_device_types[] = { &device_interface, NULL };
static const struct wl_interface *device_source_types[] = { &source_interface };
static const struct wl_interface *device_offer_types[] = { &offer_interface };
static const struct wl_message manager_methods[] = {
    { "create_data_source", "n", manager_source_types },
    { "get_data_device", "no", manager_device_types },
    { "destroy", "", NULL }
};
static const struct wl_message source_methods[] = {
    { "offer", "s", NULL }, { "destroy", "", NULL }
};
static const struct wl_message source_events[] = {
    { "send", "sh", NULL }, { "cancelled", "", NULL }
};
static const struct wl_message device_methods[] = {
    { "set_selection", "?o", device_source_types }, { "destroy", "", NULL },
    { "set_primary_selection", "?o", device_source_types }
};
static const struct wl_message device_events[] = {
    { "data_offer", "n", device_offer_types },
    { "selection", "?o", device_offer_types }, { "finished", "", NULL },
    { "primary_selection", "?o", device_offer_types }
};
static const struct wl_message offer_methods[] = {
    { "receive", "sh", NULL }, { "destroy", "", NULL }
};
static const struct wl_message offer_events[] = { { "offer", "s", NULL } };

static uint32_t ext_manager_name, wlr_manager_name, seat_name;
static uint32_t wlr_manager_version;
static uint32_t manager_bind_version;
static bool stopped, source_cancelled, device_lost;
static unsigned char *text;
static size_t text_length;
static struct {
    int fd;
    size_t offset;
    int64_t deadline;
} transfers[MAX_TRANSFERS];

struct read_offer {
    struct wl_proxy *proxy;
    bool mimes[OFFER_MIME_COUNT];
};

static struct read_offer read_offers[MAX_OFFERS];
static struct read_offer *read_primary_offer;
static bool read_requested, read_no_selection, read_failed;
static int read_pipe_fd = -1, read_pipe_write_fd = -1;
static bool read_need_flush;
static unsigned char *read_buffer;
static size_t read_length;
static int64_t read_deadline;

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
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

static void registry_global(void *data, struct wl_registry *registry, uint32_t name,
                            const char *interface, uint32_t version) {
    (void)data; (void)registry;
    if (strcmp(interface, "ext_data_control_manager_v1") == 0) ext_manager_name = name;
    if (strcmp(interface, "zwlr_data_control_manager_v1") == 0) {
        wlr_manager_name = name;
        wlr_manager_version = version;
    }
    if (!seat_name && strcmp(interface, "wl_seat") == 0) seat_name = name;
}

static void registry_removed(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data; (void)registry;
    if (name == seat_name) device_lost = stopped = true;
}

static void seat_capabilities(void *data, struct wl_seat *seat, uint32_t capabilities) {
    (void)data; (void)seat; (void)capabilities;
}

static void offer_mime(void *data, struct wl_proxy *offer, const char *mime) {
    (void)data; (void)offer; (void)mime;
}

static void device_offer(void *data, struct wl_proxy *device, struct wl_proxy *offer) {
    (void)data; (void)device;
    static void (*listener[])(void) = { (void (*)(void))offer_mime };
    api.listen(offer, listener, NULL);
}

static void destroy_offer(void *data, struct wl_proxy *device, struct wl_proxy *offer) {
    (void)data; (void)device;
    if (offer) {
        api.marshal(offer, 1, NULL);
        api.destroy(offer);
    }
}

static void read_offer_mime(void *data, struct wl_proxy *offer, const char *mime) {
    (void)offer;
    struct read_offer *state = data;
    for (int i = 0; i < OFFER_MIME_COUNT; i++) {
        if (strcmp(PREFERRED_MIMES[i], mime) == 0) state->mimes[i] = true;
    }
}

static void read_device_offer(void *data, struct wl_proxy *device, struct wl_proxy *offer) {
    (void)data; (void)device;
    for (int i = 0; i < MAX_OFFERS; i++) {
        if (read_offers[i].proxy) continue;
        read_offers[i].proxy = offer;
        memset(read_offers[i].mimes, 0, sizeof(read_offers[i].mimes));
        static void (*listener[])(void) = { (void (*)(void))read_offer_mime };
        api.listen(offer, listener, &read_offers[i]);
        return;
    }
}

static void read_device_selection(void *data, struct wl_proxy *device, struct wl_proxy *offer) {
    (void)data; (void)device; (void)offer;
}

static void request_primary_read(void) {
    if (!read_primary_offer || read_requested || read_failed) return;
    int mime_index = -1;
    for (int i = 0; i < OFFER_MIME_COUNT; i++) {
        if (read_primary_offer->mimes[i]) {
            mime_index = i;
            break;
        }
    }
    // The protocol promises every offer MIME event arrives before primary_selection.
    if (mime_index < 0) {
        read_no_selection = true;
        return;
    }
    int fds[2];
    if (pipe(fds) < 0) {
        read_failed = true;
        return;
    }
    int flags = fcntl(fds[0], F_GETFL);
    if (flags == -1 || fcntl(fds[0], F_SETFL, flags | O_NONBLOCK) == -1) {
        close(fds[0]);
        close(fds[1]);
        read_failed = true;
        return;
    }
    union wl_argument args[] = {
        { .s = PREFERRED_MIMES[mime_index] }, { .h = fds[1] }
    };
    api.marshal(read_primary_offer->proxy, 0, args);
    read_pipe_fd = fds[0];
    read_pipe_write_fd = fds[1];
    read_need_flush = true;
    read_requested = true;
}

static void read_device_primary_selection(void *data, struct wl_proxy *device,
                                          struct wl_proxy *offer) {
    (void)data; (void)device;
    if (read_requested || read_no_selection || read_failed) return;
    if (!offer) {
        read_no_selection = true;
        return;
    }
    for (int i = 0; i < MAX_OFFERS; i++) {
        if (read_offers[i].proxy == offer) {
            read_primary_offer = &read_offers[i];
            break;
        }
    }
    if (!read_primary_offer) {
        read_no_selection = true;
        return;
    }
    request_primary_read();
}

static void finished(void *data, struct wl_proxy *object) {
    (void)data; (void)object;
    device_lost = stopped = true;
}

static void cancelled(void *data, struct wl_proxy *object) {
    (void)data; (void)object;
    source_cancelled = stopped = true;
}

static void source_send(void *data, struct wl_proxy *source, const char *mime, int fd) {
    (void)data; (void)source; (void)mime;
    for (int i = 0; i < MAX_TRANSFERS; i++) {
        if (transfers[i].fd != -1) continue;
        int flags = fcntl(fd, F_GETFL);
        if (flags == -1 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1) break;
        transfers[i].fd = fd;
        transfers[i].offset = 0;
        transfers[i].deadline = now_ms() + TRANSFER_TIMEOUT_MS;
        return;
    }
    close(fd);
}

static int load_wayland(void) {
    void *library = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!library) return -1;
#define LOAD(member, symbol) do { api.member = dlsym(library, symbol); if (!api.member) return -1; } while (0)
    LOAD(connect, "wl_display_connect");
    LOAD(disconnect, "wl_display_disconnect");
    LOAD(roundtrip, "wl_display_roundtrip");
    LOAD(get_fd, "wl_display_get_fd");
    LOAD(prepare_read, "wl_display_prepare_read");
    LOAD(cancel_read, "wl_display_cancel_read");
    LOAD(read_events, "wl_display_read_events");
    LOAD(dispatch_pending, "wl_display_dispatch_pending");
    LOAD(flush, "wl_display_flush");
    LOAD(construct, "wl_proxy_marshal_array_constructor_versioned");
    LOAD(marshal, "wl_proxy_marshal_array");
    LOAD(listen, "wl_proxy_add_listener");
    LOAD(destroy, "wl_proxy_destroy");
    LOAD(registry_interface, "wl_registry_interface");
    LOAD(seat_interface, "wl_seat_interface");
#undef LOAD
    return 0;
}

static struct wl_proxy *bind(struct wl_proxy *registry, uint32_t name,
                             const struct wl_interface *interface, uint32_t version) {
    union wl_argument args[] = { { .u = name }, { .s = interface->name },
                                { .u = version }, { .n = 0 } };
    return api.construct(registry, 0, args, interface, version);
}

static void configure_protocol(void) {
    bool ext = ext_manager_name != 0;
    manager_bind_version = ext ? 1 : (wlr_manager_version >= 2 ? 2 : 1);
    manager_interface = (struct wl_interface){
        ext ? "ext_data_control_manager_v1" : "zwlr_data_control_manager_v1",
        ext ? 1 : 2, 3, manager_methods, 0, NULL
    };
    source_interface = (struct wl_interface){
        ext ? "ext_data_control_source_v1" : "zwlr_data_control_source_v1",
        1, 2, source_methods, 2, source_events
    };
    device_interface = (struct wl_interface){
        ext ? "ext_data_control_device_v1" : "zwlr_data_control_device_v1",
        ext ? 1 : 2, 3, device_methods, 4, device_events
    };
    offer_interface = (struct wl_interface){
        ext ? "ext_data_control_offer_v1" : "zwlr_data_control_offer_v1",
        1, 2, offer_methods, 1, offer_events
    };
    manager_device_types[1] = api.seat_interface;
}

static int read_text(void) {
    text = malloc(MAX_TEXT_BYTES + 1);
    if (!text) return -1;
    while (text_length <= MAX_TEXT_BYTES) {
        ssize_t count = read(STDIN_FILENO, text + text_length, MAX_TEXT_BYTES + 1 - text_length);
        if (count < 0 && errno == EINTR) continue;
        if (count < 0) return -1;
        if (count == 0) return 0;
        text_length += (size_t)count;
    }
    return -1;
}

static void close_transfer(int index) {
    close(transfers[index].fd);
    transfers[index].fd = -1;
}

static int serve(struct wl_display *display) {
    while (!stopped) {
        while (api.prepare_read(display) != 0) {
            if (api.dispatch_pending(display) < 0 || stopped) return 0;
        }
        struct pollfd fds[MAX_TRANSFERS + 1] = { { api.get_fd(display), POLLIN, 0 } };
        int flush_result = api.flush(display);
        if (flush_result < 0 && errno != EAGAIN) {
            api.cancel_read(display);
            return -1;
        }
        if (flush_result < 0) fds[0].events |= POLLOUT;
        int timeout = -1;
        int64_t now = now_ms();
        for (int i = 0; i < MAX_TRANSFERS; i++) {
            fds[i + 1] = (struct pollfd){ transfers[i].fd, POLLOUT, 0 };
            if (transfers[i].fd == -1) continue;
            int remaining = (int)(transfers[i].deadline - now);
            if (remaining < 0) remaining = 0;
            if (timeout == -1 || remaining < timeout) timeout = remaining;
        }
        int ready = poll(fds, MAX_TRANSFERS + 1, timeout);
        if (ready > 0 && (fds[0].revents & POLLIN)) {
            if (api.read_events(display) < 0) return -1;
        } else {
            api.cancel_read(display);
        }
        if (ready < 0 && errno == EINTR) continue;
        if (ready < 0 || (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL))) return -1;
        if (api.dispatch_pending(display) < 0) return -1;
        for (int i = 0; i < MAX_TRANSFERS; i++) {
            if (transfers[i].fd == -1) continue;
            if (now_ms() >= transfers[i].deadline ||
                (fds[i + 1].revents & (POLLERR | POLLHUP | POLLNVAL))) {
                close_transfer(i);
                continue;
            }
            if (!(fds[i + 1].revents & POLLOUT)) continue;
            size_t remaining = text_length - transfers[i].offset;
            ssize_t count = write(transfers[i].fd, text + transfers[i].offset,
                                  remaining > 65536 ? 65536 : remaining);
            if (count > 0) {
                transfers[i].offset += (size_t)count;
                transfers[i].deadline = now_ms() + TRANSFER_TIMEOUT_MS;
            }
            if (transfers[i].offset == text_length ||
                (count < 0 && errno != EAGAIN && errno != EINTR)) close_transfer(i);
        }
    }
    return 0;
}

static int flush_read_request(struct wl_display *display) {
    if (!read_need_flush) return 0;
    int result = api.flush(display);
    if (result < 0) {
        if (errno == EAGAIN) return 0;
        return -1;
    }
    close(read_pipe_write_fd);
    read_pipe_write_fd = -1;
    read_need_flush = false;
    return 0;
}

// Return 0 for "need more", 1 for EOF, -1 for a read error, -2 when the selection is too large.
static int drain_read_pipe(void) {
    for (;;) {
        if (read_length > MAX_TEXT_BYTES) return -2;
        size_t room = MAX_TEXT_BYTES + 1 - read_length;
        ssize_t count = read(read_pipe_fd, read_buffer + read_length, room);
        if (count > 0) {
            read_length += (size_t)count;
            if (read_length > MAX_TEXT_BYTES) return -2;
            read_deadline = now_ms() + TRANSFER_TIMEOUT_MS;
            continue;
        }
        if (count == 0) return 1;
        if (errno == EINTR) continue;
        if (errno == EAGAIN || errno == EWOULDBLOCK) return 0;
        return -1;
    }
}

static int fetch_wayland_primary(struct wl_display *display, struct wl_proxy *registry) {
    struct wl_proxy *seat = bind(registry, seat_name, api.seat_interface, 1);
    struct wl_proxy *manager = bind(
        registry, ext_manager_name ? ext_manager_name : wlr_manager_name,
        &manager_interface, manager_bind_version);
    if (!seat || !manager) return 70;
    static void (*seat_listener[])(void) = { (void (*)(void))seat_capabilities };
    api.listen(seat, seat_listener, NULL);
    union wl_argument device_args[] = { { .n = 0 }, { .o = (struct wl_object *)seat } };
    struct wl_proxy *device = api.construct(
        manager, 1, device_args, &device_interface, manager_bind_version);
    if (!device) return 70;
    static void (*device_listener[])(void) = {
        (void (*)(void))read_device_offer,
        (void (*)(void))read_device_selection,
        (void (*)(void))finished,
        (void (*)(void))read_device_primary_selection
    };
    api.listen(device, device_listener, NULL);
    if (api.roundtrip(display) < 0 || device_lost) return 70;
    if (read_failed) return 70;
    if (!read_requested) return 0;
    if (flush_read_request(display) < 0) return 70;
    read_buffer = malloc(MAX_TEXT_BYTES + 1);
    if (!read_buffer) return 71;
    read_deadline = now_ms() + TRANSFER_TIMEOUT_MS;
    for (;;) {
        while (api.prepare_read(display) != 0) {
            if (api.dispatch_pending(display) < 0 || device_lost) return 70;
        }
        if (flush_read_request(display) < 0) {
            api.cancel_read(display);
            return 70;
        }
        struct pollfd fds[2] = {
            { api.get_fd(display), POLLIN, 0 },
            { read_pipe_fd, POLLIN, 0 }
        };
        if (read_need_flush) fds[0].events |= POLLOUT;
        int64_t remaining = read_deadline - now_ms();
        if (remaining <= 0) {
            api.cancel_read(display);
            return 70;
        }
        int ready = poll(fds, 2, (int)remaining);
        if (ready > 0 && (fds[0].revents & POLLIN)) {
            if (api.read_events(display) < 0) return 70;
        } else {
            api.cancel_read(display);
        }
        if (ready < 0 && errno == EINTR) continue;
        if (ready < 0) return 70;
        if (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) return 70;
        if (api.dispatch_pending(display) < 0 || device_lost) return 70;
        if (read_need_flush && (fds[0].revents & POLLOUT)) {
            if (flush_read_request(display) < 0) return 70;
        }
        if (fds[1].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL)) {
            int drained = drain_read_pipe();
            if (drained == -2) return 65;
            if (drained < 0) return 70;
            if (drained > 0) return 0;
        }
    }
}

int main(int argc, char **argv) {
    bool probe = argc == 2 && strcmp(argv[1], "--probe") == 0;
    bool read_primary = argc == 2 && strcmp(argv[1], "--read-primary") == 0;
    bool write_primary = argc == 2 && strcmp(argv[1], "--write-primary") == 0;
    if (argc > 2 || (argc == 2 && !probe && !read_primary && !write_primary)) return 64;
    int target = write_primary ? SELECTION_PRIMARY : SELECTION_CLIPBOARD;
    for (int i = 0; i < MAX_TRANSFERS; i++) transfers[i].fd = -1;
    signal(SIGPIPE, SIG_IGN);
    if (load_wayland() < 0) return read_primary ? read_x11_selection(1, MAX_TEXT_BYTES) : 69;
    struct wl_display *display = api.connect(NULL);
    if (!display) return read_primary ? read_x11_selection(1, MAX_TEXT_BYTES) : 69;
    union wl_argument new_id[] = { { .n = 0 } };
    struct wl_proxy *registry = api.construct((struct wl_proxy *)display, 1, new_id,
                                               api.registry_interface, 1);
    if (!registry) return 70;
    static void (*registry_listener[])(void) = {
        (void (*)(void))registry_global, (void (*)(void))registry_removed
    };
    api.listen(registry, registry_listener, NULL);
    if (api.roundtrip(display) < 0) return 70;
    bool have_data_control = seat_name && (ext_manager_name || wlr_manager_name);
    bool primary_supported = ext_manager_name || (wlr_manager_name && wlr_manager_version >= 2);
    if (probe) {
        if (have_data_control) return 0;
        api.disconnect(display);
        return 78;
    }
    if (read_primary) {
        if (!have_data_control || !primary_supported) {
            api.disconnect(display);
            return read_x11_selection(1, MAX_TEXT_BYTES);
        }
        configure_protocol();
        int result = fetch_wayland_primary(display, registry);
        api.disconnect(display);
        if (result != 0) return result;
        if (read_length > 0 && write_all(STDOUT_FILENO, read_buffer, read_length) < 0) return 70;
        return 0;
    }
    if (!have_data_control || (target == SELECTION_PRIMARY && !primary_supported)) {
        api.disconnect(display);
        if (read_text() < 0) return 65;
        return publish_x11_selection(text, text_length, target == SELECTION_PRIMARY);
    }
    configure_protocol();
    struct wl_proxy *seat = bind(registry, seat_name, api.seat_interface, 1);
    struct wl_proxy *manager = bind(
        registry, ext_manager_name ? ext_manager_name : wlr_manager_name,
        &manager_interface, manager_bind_version);
    if (!seat || !manager) return 70;
    static void (*seat_listener[])(void) = { (void (*)(void))seat_capabilities };
    api.listen(seat, seat_listener, NULL);
    union wl_argument device_args[] = { { .n = 0 }, { .o = (struct wl_object *)seat } };
    struct wl_proxy *device = api.construct(
        manager, 1, device_args, &device_interface, manager_bind_version);
    struct wl_proxy *source = api.construct(manager, 0, new_id, &source_interface, 1);
    if (!device || !source) return 70;
    static void (*device_listener[])(void) = {
        (void (*)(void))device_offer, (void (*)(void))destroy_offer,
        (void (*)(void))finished, (void (*)(void))destroy_offer
    };
    static void (*source_listener[])(void) = { (void (*)(void))source_send, (void (*)(void))cancelled };
    api.listen(device, device_listener, NULL);
    api.listen(source, source_listener, NULL);
    if (read_text() < 0) return 65;
    for (int i = 0; i < OFFER_MIME_COUNT; i++) {
        union wl_argument args[] = { { .s = PREFERRED_MIMES[i] } };
        api.marshal(source, 0, args);
    }
    union wl_argument selection[] = { { .o = (struct wl_object *)source } };
    api.marshal(device, target == SELECTION_PRIMARY ? 2 : 0, selection);
    if (api.roundtrip(display) < 0 || device_lost) return 70;
    // An immediate external replacement is a completed copy, not a failed publication.
    if (source_cancelled) return 0;
    int ready[2];
    if (pipe(ready) < 0) return 71;
    pid_t pid = fork();
    if (pid < 0) return 71;
    if (pid > 0) {
        close(ready[1]);
        char ack = 0;
        ssize_t count;
        do { count = read(ready[0], &ack, 1); } while (count < 0 && errno == EINTR);
        _exit(count == 1 && ack == 1 ? 0 : 71);
    }
    close(ready[0]);
    signal(SIGHUP, SIG_IGN);
    if (setsid() < 0) return 71;
    int devnull = open("/dev/null", O_RDWR);
    if (devnull < 0) return 71;
    for (int fd = 0; fd < 3; fd++) if (dup2(devnull, fd) < 0) return 71;
    if (devnull > 2) close(devnull);
    if (chdir("/") < 0) return 71;
    // Acknowledge only after the owner can survive app exit and serve pastes.
    if (write(ready[1], "\1", 1) != 1) return 71;
    close(ready[1]);
    return serve(display) < 0 ? 70 : 0;
}
