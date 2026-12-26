"""Usage: python -I second-client-text-check.py <marker> <server profile dir> <desktop A profile dir> <desktop B profile dir>
Run while the text is unsaved. The marker may be stored only in desktop A's profile."""
import os, sys, zlib

marker, server, a, b = sys.argv[1:]
needles = [marker.encode(), marker.encode("utf-16-le")]

def hits(root):
    found, unread = [], []
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            try:
                with open(path, "rb") as file:
                    data = file.read()
            except OSError as error:
                unread.append(f"{path}: {error.strerror}")
                continue
            if data[:2] == b"\x1f\x8b":
                try:
                    data += zlib.decompress(data, 47)
                except zlib.error:
                    pass
            if any(needle in data for needle in needles):
                found.append(path)
    return found, unread

ok = True
for name, root, wanted in (("server", server, False), ("desktop A", a, True), ("desktop B", b, False)):
    if not os.path.isdir(root):
        sys.exit(f"{name}: no such folder {root}")
    found, unread = hits(root)
    good = bool(found) == wanted
    ok &= good
    print(("PASS" if good else "FAIL"), name, "stores the text" if found else "does not store the text", *found, sep="\n  ")
    for line in unread:
        print("  not read:", line)
sys.exit(0 if ok else 1)
