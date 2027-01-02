"""forget.py DIR FILE...: drop every file under DIR from the page cache, then print the MB of each FILE still there."""
import os, subprocess, sys
os.sync()
for d, _, fs in os.walk(sys.argv[1]):
    for f in fs:
        p = os.path.join(d, f)
        if os.path.islink(p): continue
        h = os.open(p, os.O_RDONLY); os.posix_fadvise(h, 0, 0, os.POSIX_FADV_DONTNEED); os.close(h)
c = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cached.py')
print(' '.join(subprocess.check_output([sys.executable, '-I', c, f], text=True).strip() for f in sys.argv[2:]))
