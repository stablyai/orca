#ifndef ORCA_X11_CLIPBOARD_PUBLISHER_H
#define ORCA_X11_CLIPBOARD_PUBLISHER_H

#include <stddef.h>

int publish_x11_selection(const unsigned char *text, size_t length, int primary);
int read_x11_selection(int primary, size_t max_length);

#endif
