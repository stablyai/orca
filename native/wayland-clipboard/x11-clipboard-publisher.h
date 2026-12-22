#ifndef ORCA_X11_CLIPBOARD_PUBLISHER_H
#define ORCA_X11_CLIPBOARD_PUBLISHER_H

#include <stddef.h>

#define CLIPBOARD_NOT_CLAIMED 72
int start_clipboard_owner(void);

int publish_x11_clipboard(const unsigned char *text, size_t length);

#endif
