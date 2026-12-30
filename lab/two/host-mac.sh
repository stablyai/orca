#!/bin/bash
# A Linux machine beside the app on macOS, reached at 127.0.0.1:2222. host-mac.sh <public key>
set -euo pipefail
D=$(cd "$(dirname "$0")/.." && pwd)
limactl start --tty=false --name=h --vm-type=vz --cpus=2 --memory=4 --containerd=none --set '.portForwards=[{"guestPort":2222,"hostPort":2222}]' template://ubuntu-24.04
mkdir -p /tmp/up; cp "$1" /tmp/up/key.pub; cp "$D/ui/seed.sh" "$D/two/host-setup.sh" "$D/two/pace.py" "$D/two/table.py" /tmp/up/
tar -C /tmp -cf - up | limactl shell --workdir / h sudo tar -C /tmp -xf -
limactl shell --workdir / h sudo bash -c 'chmod -R a+rX /tmp/up; cp /tmp/up/pace.py /usr/local/bin/; bash /tmp/up/host-setup.sh /tmp/up/key.pub /tmp/up/seed.sh 2222'
for i in $(seq 30); do nc -z 127.0.0.1 2222 && break; sleep 1; done
