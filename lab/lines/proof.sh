# LAB ONLY. proof.sh <main commit>   in a checkout of the change: builds every Bun program with main's xterm and with the change's, same paths.
set -uo pipefail
BASE=$1 X=src/packages/xterm S=config/scripts P=$RUNNER_TEMP/proof E=; [ "$RUNNER_OS" = Windows ] && E=.exe
git fetch -q --depth=1 origin "$BASE"; echo "changed against main:"; git diff --name-only "$BASE" HEAD | sed 's/^/  /'
[ -z "$(git diff --name-only "$BASE" HEAD -- . ":!$X")" ] || exit 1
EXT='--external electron --external node-pty --external @parcel/watcher --external fsevents --external cpu-features'
all() { # all <name>
  local O=$P/$1; mkdir -p "$O"; pnpm build:packages > "$O/packages.log" 2>&1 || { tail -20 "$O/packages.log"; exit 1; }
  cp -R $X/headless/source "$O/source"; cp $X/headless/lib-headless/xterm-headless.js $X/lib/xterm.mjs $X/lib/xterm.js "$O/"
  # What goes into each compile, as JavaScript.
  for e in server:$S/orcad-distribution/server-bundle/orcad-bun-entry.ts desktop:$S/desktop-build/orca-runtime-bun-entry.ts daemon:$S/desktop-build/orca-daemon-runtime-bun-entry.ts cli:src/cli/index.ts; do
    bun build "${e#*:}" --target=bun --minify --conditions=orca-source --define __ORCA_BUN_AOT__=true $EXT --outdir "$O/js/${e%%:*}" > /dev/null || echo "JS FAILED ${e%%:*}"
    bun build "${e#*:}" --target=bun --conditions=orca-source --define __ORCA_BUN_AOT__=true $EXT --outdir "$O/plain/${e%%:*}" > /dev/null || echo "JS FAILED ${e%%:*}"
  done
  # The programs themselves. Later packaging steps of these scripts may fail here; only the compiled file counts.
  rm -rf out/p; node $S/orcad-distribution/server-bundle/build-orcad-bun.mjs --aot --out-dir out/p/server > "$O/server.log" 2>&1; mv out/p/server/orcad$E "$O/server.bin" || tail -5 "$O/server.log"
  node $S/desktop-build/build-desktop-bun-aot-runtime.mjs --out-dir out/p/desktop > "$O/desktop.log" 2>&1; mv out/p/desktop/orca-runtime$E "$O/desktop.bin" || tail -5 "$O/desktop.log"
  node $S/desktop-build/build-daemon-jit-runtime.mjs --out-dir out/p/daemon > "$O/daemon.log" 2>&1; mv out/p/daemon/orca-daemon-runtime$E "$O/daemon.bin" || tail -5 "$O/daemon.log"
  ls -la "$O"/*.bin
}
all new
git checkout -q "$BASE" -- $X; all main
bad=0
same() { if cmp -s "$P/new/$1" "$P/$2/$1"; then echo "SAME     $1 $(shasum -a 256 "$P/new/$1" | cut -c1-16)"; else echo "DIFFERS  $1"; return 1; fi; }
echo "== source Bun compiles"; diff -r "$P/main/source" "$P/new/source"
echo "== JavaScript that goes into each compile"
for d in js plain; do (cd "$P/new/$d"; find . -type f | sort) | while read -r f; do same "$d/$f" main; done; done | tee "$P/js.txt"; grep -q DIFFERS "$P/js.txt" && bad=1
echo "copies of the line class in each (constructor sets _compactBg):"; for e in server desktop daemon cli; do printf '  %s: ' $e; cat "$P"/new/plain/$e/*.js | grep -c '_compactBg = 0;' ; done
echo "== compiled programs"; again=0
for b in server desktop daemon; do same $b.bin main || again=1; done
if [ $again = 1 ]; then echo "== is the compiler itself repeatable? main built twice"; all main2; for b in server desktop daemon; do cmp -s "$P/main/$b.bin" "$P/main2/$b.bin" && echo "SAME     $b" || echo "DIFFERS  $b (main against main), bytes: $(cmp -l "$P/main/$b.bin" "$P/main2/$b.bin" | wc -l); change against main: $(cmp -l "$P/main/$b.bin" "$P/new/$b.bin" | wc -l)"; done; fi
echo "== Node and desktop files"; shasum -a 256 "$P"/new/xterm* "$P"/main/xterm*
exit $bad
