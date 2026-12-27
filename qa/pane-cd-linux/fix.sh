{ orca_unescape() {
  orca_todo=$1 orca_text=
  while :; do
    case "$orca_todo" in *\\[0-7][0-7][0-7]*) ;; *) break ;; esac
    orca_text=$orca_text${orca_todo%%\\*} orca_todo=${orca_todo#*\\}
    orca_char=$(printf "\\${orca_todo%"${orca_todo#???}"}x")
    orca_text=$orca_text${orca_char%x} orca_todo=${orca_todo#???}
  done
  orca_text=$orca_text$orca_todo
}
orca_on_drive() {
  orca_mount=$(while read -r orca_key orca_value; do
    [ "$orca_key" != mnt_id: ] || echo "$orca_value"
  done 2>/dev/null 9<. </proc/self/fdinfo/9)
  while read -r orca_id orca_parent orca_device orca_root orca_point orca_rest; do
    [ "$orca_id" = "$orca_mount" ] || continue
    orca_rest=${orca_rest#* - }
    case "$orca_rest" in "cifs "*|"smb3 "*)
      orca_unescape "$orca_point"
      orca_point=$orca_text
      orca_real=$(cd "$1" && pwd -P)
      [ "$orca_real" = "$1" ] || case "$orca_real/" in "$orca_point"/*) return 0 ;; esac
      [ "$orca_point" = "$1" ]; return ;;
    esac
    case "$orca_rest" in "drvfs "*|"virtiofs "*|"9p "*aname=drvfs*) ;; *) return 1 ;; esac
    [ "$(pwd -P)" = "$PWD" ] || return 0
    [ "$orca_root" = / ] || return 1
    case "${orca_rest#* }" in [qQ]:*) ;; [A-Za-z]:*) return 1 ;; esac
    return 0
  done 2>/dev/null </proc/self/mountinfo
  return 0
}
orca_other=
orca_open() { cd "$1$2" 2>/dev/null || return 1; orca_on_drive "$1" || { orca_other=$PWD; return 1; }; }
{ orca_drive=$(wslpath -u 'Q:\' 2>/dev/null) && case "$orca_drive" in /*) ;; *) false ;; esac && orca_open "${orca_drive%/}" '/project'; } ||
orca_open /mnt/q '/project' || {
  if [ -n "$orca_other" ]; then
    printf '%s\n' "Orca did not open $orca_other: in this WSL distro it is not the folder on your Windows drive Q:. Starting in your home folder." >&2
  else
    echo "Orca could not open the project folder in this WSL distro; starting in your home folder." >&2
  fi
  cd "$HOME" 2>/dev/null || cd /
}; }