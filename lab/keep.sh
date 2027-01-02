#!/bin/bash
# keep.sh ROOT: a copy of the desktop builder that also saves the recorder program and its raw lists beside $KEEP
f=$1/config/scripts/desktop-build; sed -e 's|^  verifyNativeBinaryFormat(buildBinPath.*|&\n  if (process.env.KEEP) { copyFileSync(buildBinPath, process.env.KEEP); chmodSync(process.env.KEEP, 0o755) }|' -e 's|^        const summary = merge.*|        if (process.env.KEEP) { for (const f of orderInputs) { copyFileSync(f, `${process.env.KEEP}.${f.split("/").at(-1)}`) } }\n&|' $f/build-desktop-bun-aot-runtime.mjs > $f/build-lab.mjs
grep -c 'process.env.KEEP' $f/build-lab.mjs
