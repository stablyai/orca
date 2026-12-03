#!/bin/bash

export LC_ALL=C

version='(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}'
deployment='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
[[ $# -ge 4 && $2 == HW-work && $3 =~ ^$deployment$ && $4 =~ ^$version$ ]] || exit 2
case $1 in
  supports | prepare) [[ $# == 4 ]] || exit 2 ;;
  activate | verify) [[ $# == 6 && $5 =~ ^[0-9a-f]{64}$ && $6 =~ ^$version$ ]] || exit 2 ;;
  *) exit 2 ;;
esac

# SSH reconstructs a command string; only validated words reach it.
exec /usr/bin/ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes \
  -o PermitLocalCommand=no -o ControlPath=none -o ConnectTimeout=10 \
  orca-hw-work-update "$@"