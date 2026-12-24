#!/bin/bash
# history files kept in the distro
grep -rlE "echo (first|second)-" ~ --include='*hist*' 2>/dev/null | while read f; do echo "$f: $(grep -E 'echo (first|second)-' "$f" | tr '\n' ';')"; done
