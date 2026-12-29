#!/bin/sh
# Stands in for /bin/launchctl in `slowctl`: hangs `bootstrap` as told in slow.conf ("mode once late-seconds log"), else is the real one.
[ "$1" = bootstrap ] && [ -f "$0.conf" ] || exec /bin/launchctl "$@"
read -r mode once late log < "$0.conf"
[ "$once" = 1 ] && rm -f "$0.conf"
# 2 = later tries never reach launchd, so the last fallback serves.
[ "$once" = 2 ] && echo "never 0 0 $log" > "$0.conf"
case "$mode" in
reached) /bin/launchctl bootstrap "$2" "$3"; echo "reached launchd $?" >> "$log" ;;
late)
  job="$log.$$.plist"; cp "$3" "$job"
  # Own session, so ending this process does not end the late request.
  /usr/bin/perl -MPOSIX -e 'fork && exit; POSIX::setsid; exec @ARGV' /bin/sh -c \
    'sleep "$1"; /bin/launchctl bootstrap "$2" "$3"; echo "late bootstrap $?" >> "$4"; rm -f "$3"' - "$late" "$2" "$job" "$log" </dev/null >/dev/null 2>&1
  echo "late set" >> "$log" ;;
*) echo "never sent" >> "$log" ;;
esac
exec /bin/sleep 14
