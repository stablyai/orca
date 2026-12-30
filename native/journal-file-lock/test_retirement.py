"""Run with python test_retirement.py in a native compiler shell."""

import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

# Pause after the real unlink, before the helper can touch a successor's files.
HARNESS = r"""
#include <stdio.h>
#include <stdlib.h>
static void pause_after_unlink(void) {
    puts("unlinked");
    fflush(stdout);
    getchar();
}
#ifdef _WIN32
#define _WIN32_WINNT 0x0602
#include <windows.h>
static DWORD attributes(const wchar_t *path) {
    char *error = getenv("ROLLBACK_ERROR");
    if (!error) return GetFileAttributesW(path);
    SetLastError(atoi(error));
    return INVALID_FILE_ATTRIBUTES;
}
static HANDLE retiring;
static BOOL dispose(HANDLE file, FILE_INFO_BY_HANDLE_CLASS kind, LPVOID data, DWORD size) {
    retiring = file;
    return SetFileInformationByHandle(file, kind, data, size);
}
static BOOL close_handle(HANDLE file) {
    BOOL closed = CloseHandle(file);
    if (closed && file == retiring) pause_after_unlink();
    return closed;
}
#define GetFileAttributesW attributes
#define SetFileInformationByHandle dispose
#define CloseHandle close_handle
#else
#include <unistd.h>
static int remove_file(const char *name) {
    static int first = 1;
    int result = unlink(name);
    if (first && !result) {
        first = 0;
        pause_after_unlink();
    }
    return result;
}
#define unlink remove_file
#endif
#include "main.c"
"""


class Retirement(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name)
        source = Path(__file__).resolve().parent
        cls.helper = root / "helper.exe"
        (root / "test.c").write_text(HARNESS)
        if os.name == "nt":
            args = ["cl", "/nologo", f"/I{source}", "test.c", "/Fe:helper.exe"]
        else:
            args = ["cc", "-I", source, "test.c", "-o", cls.helper]
        subprocess.run(args, cwd=root, check=True)

    def setUp(self):
        # Linux rejects tmpfs for journal retirement, even when it backs /tmp.
        temp = tempfile.TemporaryDirectory(dir=Path.cwd() if sys.platform == "linux" else None)
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "history.db"
        db = sqlite3.connect(self.db)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("CREATE TABLE old(x)")
        db.close()

    def test_successor_commit(self):
        with subprocess.Popen([self.helper, self.db], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as helper:
            self.assertEqual(helper.stdout.readline(), "locked\n")
            helper.stdin.write("retire 0\n")
            helper.stdin.flush()
            self.assertEqual(helper.stdout.readline(), "unlinked\n")
            self.assertFalse(self.db.exists())
            # A separate writer exits without checkpointing its only committed copy.
            subprocess.run([sys.executable, "-c", """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=WAL")
db.execute("PRAGMA wal_autocheckpoint=0")
db.execute("CREATE TABLE chat(x)")
db.execute("INSERT INTO chat VALUES('saved')")
db.commit()
assert db.execute("SELECT x FROM chat").fetchone() == ('saved',)
os._exit(0)
""", self.db], check=True)
            self.assertGreater(Path(str(self.db) + "-wal").stat().st_size, 0)
            self.assertEqual(helper.communicate("\n", timeout=10)[0], "retired\n")
            self.assertEqual(helper.returncode, 0)
        db = sqlite3.connect(self.db)
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT x FROM chat").fetchall(), [("saved",)])

    def test_rollback_present(self):
        rollback = Path(str(self.db) + "-journal")
        rollback.touch()
        self.assert_refused(os.environ)
        self.assertTrue(rollback.exists())

    @unittest.skipUnless(os.name == "nt", "Windows attribute lookup")
    def test_rollback_unknown(self):
        for error in ("3", "5", "1117"):  # path missing, access denied, I/O error
            with self.subTest(error=error):
                self.db.touch()
                self.assert_refused(dict(os.environ, ROLLBACK_ERROR=error))

    def assert_refused(self, env):
        result = subprocess.run([self.helper, self.db], input="retire 0\n",
                                text=True, env=env, timeout=10)
        self.assertEqual(result.returncode, 7)
        self.assertTrue(self.db.exists())


if __name__ == "__main__":
    unittest.main()
