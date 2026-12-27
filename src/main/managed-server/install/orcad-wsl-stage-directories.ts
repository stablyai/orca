/** A rename preserves the source ACL. For repairs inside existing parents, inherit their
 * default ACL in an empty private directory, then rebuild the new subtree off-slot. */
export const WSL_INHERIT_DIRECTORY_COMMAND = [
  'build_tree() {',
  '  mkdir -- "$2" || exit 1;',
  '  for child in "$1"/* "$1"/.[!.]* "$1"/..?*; do',
  '    [ -e "$child" ] || [ -L "$child" ] || continue;',
  '    rv; target="$2/${child##*/}";',
  '    if [ -d "$child" ] && [ ! -L "$child" ]; then',
  '      (build_tree "$child" "$target") || exit $?;',
  '    else',
  '      mv -- "$child" "$target" || exit 1;',
  '    fi;',
  '  done;',
  '};',
  'inherit_directory() {',
  '  [ -n "$3" ] && [ -d "$e" ] && [ ! -L "$e" ] || return 0;',
  '  if [ -d "$dst" ] && [ ! -L "$dst" ]; then return 0; fi;',
  '  seed="$2/${stage##*/}"; journal="$stage/.added/$3/${stage##*/}";',
  '  private="$stage/.inherit/$p";',
  '  mkdir -p -- "${journal%/*}" "${private%/*}" || exit 1;',
  '  rv; [ ! -e "$seed" ] && [ ! -L "$seed" ] || exit 1;',
  '  { (: > "$journal") && mkdir -m 700 -- "$seed"; } || { rm -f -- "$journal"; exit 1; };',
  '  rv; mv -- "$seed" "$private" && rm -f -- "$journal" || exit 1;',
  '  (build_tree "$e" "$private/tree") || exit $?;',
  '  e="$private/tree"; rv;',
  '};'
].join(' ')
