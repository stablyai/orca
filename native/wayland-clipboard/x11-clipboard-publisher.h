#ifndef ORCA_X11_CLIPBOARD_PUBLISHER_H
#define ORCA_X11_CLIPBOARD_PUBLISHER_H

#include <stddef.h>

struct clipboard_format {
    const char *mime;
    unsigned char *bytes;
    size_t length;
};

int publish_x11_clipboard(const struct clipboard_format *formats, unsigned int count);

#endif
