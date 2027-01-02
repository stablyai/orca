#!/bin/bash
# around.sh: on a runner. Mapping-around switched off per process (userfaultfd) against the split, daemon alone.
set -uo pipefail; W=$(cd "$(dirname "$0")/.."; pwd); cd $W; L=$HOME/.cache/blp; O=$HOME/out; mkdir -p $L $O; export TMPDIR=/tmp SUDO=1
uname -r | tee $O/host.txt; sysctl vm.unprivileged_userfaultfd | tee -a $O/host.txt
python3 lab/patch.py; python3 lab/patch2.py; lab/build.sh main big; lab/build.sh lab big $W/lab/list.order; git checkout -q src; ls $L/{main,lab}/orca-runtime || exit 1
OFF='{"LAB_NODROP":"1"}'
one() { sync; sudo sh -c 'echo 3 > /proc/sys/vm/drop_caches'; sleep 2; WARM2=65 EXTRA="$4" lab/run.sh $2 $3 $1 75 > /dev/null 2> $O/$1.err || { echo "FAILED $1"; head -c 600 $O/$1.err; }; mkdir -p $O/$1; cp $L/r/$1/result.json $O/$1/; python3 lab/around.py $O/$1; }
for i in 1 2 3; do for v in $(echo node main list drop split early earlydrop earlydroprandom | tr ' ' '\n' | { [ $i = 2 ] && tac || cat; }); do case $v in
 node) one $v-$i node $PKG/orca-ide '{}';; main) one $v-$i bun $L/main/orca-runtime "$OFF";; list) one $v-$i bun $L/lab/orca-runtime "$OFF";;
 drop) one $v-$i bun $L/lab/orca-runtime '{}';; split) one $v-$i bun $L/lab/orca-runtime '{"LAB_SPLIT":"16384"}';;
 early) one $v-$i bun $L/lab/orca-runtime '{"LAB_EARLY":"1","LAB_NODROP":"1"}';; earlydrop) one $v-$i bun $L/lab/orca-runtime '{"LAB_EARLY":"1"}';;
 *) one $v-$i bun $L/lab/orca-runtime '{"LAB_EARLY":"1","LAB_RANDOM":"1"}';; esac; done; done
sudo apt-get install -y strace > /dev/null; printf '#!/bin/bash\nexec strace -D -f -qq -o %s/t.log -e trace=mmap,mprotect,pkey_mprotect,munmap,mremap,madvise,remap_file_pages,process_vm_writev,ptrace,openat -e signal=none %s/lab/orca-runtime "$@"\n' $HOME $L > /tmp/wrap.sh; chmod +x /tmp/wrap.sh
sudo sysctl -q kernel.yama.ptrace_scope=0; NOPARTS=1 WARM2=65 EXTRA='{"LAB_EARLY":"1"}' lab/run.sh bun /tmp/wrap.sh trace 75 > /dev/null 2>&1; python3 lab/trace.py $HOME/t.log $L/lab/orca-runtime | tee $O/trace.txt
