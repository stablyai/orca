#!/bin/bash
# gap.sh: from the start of the 60 s gate to the daemon launcher, real app, disk held to N reads a second. Hint, no verdict.
set -uo pipefail; cd "$(dirname "$0")"; O=$HOME/out; mkdir -p $O $HOME/keep; P=$(ls $HOME/pkg/*.AppImage); cp $P $HOME/keep/Orca.AppImage; chmod +x $HOME/keep/Orca.AppImage
sudo apt-get update -qq; sudo apt-get install -y -qq xvfb openbox fuse3 libnss3 libgtk-3-0t64 libasound2t64 libgbm1 libxss1 libsecret-1-0 > $O/apt.log 2>&1
(cd app; npm init -y > /dev/null; npm install --no-audit --no-fund --silent playwright-core@1.64.1)
sudo loginctl enable-linger $USER; sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
echo '127.0.0.1 github.com api.github.com raw.githubusercontent.com objects.githubusercontent.com release-assets.githubusercontent.com' | sudo tee -a /etc/hosts
(Xvfb :99 -screen 0 1600x1000x24 > /dev/null 2>&1 &); sleep 2; (DISPLAY=:99 openbox > /dev/null 2>&1 &)
export DISK=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1) KIND=appimage APPFILE=$HOME/keep/Orca.AppImage TMO=4200 LAB_ENV='{"ORCA_STARTUP_DIAGNOSTICS":"1"}'
sha256sum $APPFILE; app/session.sh gap gap node; echo "ROWS $(wc -l < $O/gap/gap.jsonl) of 21"
[ $(jq -r 'select(.gap != null and .ready != null) | .gap' $O/gap/gap.jsonl | wc -l) = 21 ] || echo FAILED
