// LAB ONLY. flood <late|never> <canon|cbreak>: floods; `late` reads its input after 1 s. Ctrl+C keeps its default action.
#include <pthread.h>
#include <string.h>
#include <termios.h>
#include <unistd.h>
static void *flood(void *a) {
  char b[1000];
  for (int i = 0; i < 50; i++) memcpy(b + i * 20, "1234567890123456789\n", 20);
  for (;;) if (write(1, b, sizeof b) < 0) _exit(3);
  return a;
}
int main(int c, char **v) {
  if (c > 2 && !strcmp(v[2], "cbreak")) {
    struct termios t;
    tcgetattr(0, &t);
    t.c_lflag &= ~(ICANON | ECHO);
    tcsetattr(0, TCSANOW, &t);
  }
  pthread_t p;
  pthread_create(&p, 0, flood, 0);
  sleep(1);
  char b[65536];
  if (c > 1 && !strcmp(v[1], "late")) while (read(0, b, sizeof b) > 0) {}
  for (;;) pause();
}
