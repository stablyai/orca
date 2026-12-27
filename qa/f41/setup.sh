#!/bin/bash
# in the distro: setup.sh <folder with entry.cjs, opencode, orca-guest-helpers (built from the same sha)>; prints the F41_SHA256 for the driver
set -e
W=/var/tmp/f41; mkdir -p $W ~/.orca-wsl/guest-helpers; cp "$1/entry.cjs" "$1/helper.js" $W
sed "s#@DIR@#$W#g" "$1/opencode" > $W/opencode; chmod +x $W/opencode
ln -sf "$(command -v node)" $W/node; : > $W/requests.log
sum=$(sha256sum "$1/orca-guest-helpers"); sum=${sum%% *}
install -m 755 "$1/orca-guest-helpers" ~/.orca-wsl/guest-helpers/orca-guest-helpers-${sum:0:16}
echo "$sum"
