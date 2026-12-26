package dev.orca.app.rear;

// Fixed actions only. Callers cannot supply a shell command, task or display.
interface IRearMove {
    void destroy() = 16777114;
    boolean showBoard() = 1;
    const int SKIPPED = 0;
    const int SHOWN = 1;
    const int FAILED = 2;
    int restoreFromClock() = 2;
}
