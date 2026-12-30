#!/bin/bash
# deb/rpm must register orca-ide for headless hosts where the in-app installer cannot run.
# The shim resolves the app relative to itself, so a symlink works; discover the install directory
# because electron-builder sanitizes productName.
set -e

link="/usr/bin/orca-ide"

is_owned_link() {
  [ -L "$link" ] || return 1
  local link_target candidate candidate_target
  link_target="$(readlink -f -- "$link" 2>/dev/null || true)"
  for candidate in /opt/Orca/resources/bin/orca-ide /opt/orca-ide/resources/bin/orca-ide /opt/orca/resources/bin/orca-ide; do
    candidate_target="$(readlink -f -- "$candidate" 2>/dev/null || true)"
    if [ -n "$candidate_target" ] && [ "$link_target" = "$candidate_target" ]; then
      return 0
    fi
  done
  return 1
}

install_dir=""

for dir in /opt/Orca /opt/orca-ide /opt/orca; do
  # Never harden through a symlinked install root: chmod would dereference it and
  # strip permissions on whatever the link points at, outside the package tree.
  if [ -d "$dir" ] && [ ! -L "$dir" ]; then
    # Strip group/world write bits on upgrades: dpkg keeps the mode of every directory that already
    # exists, so a writable resources/ would still let any local user swap the app's code.
    chmod go-w "$dir" || true
    if command -v find >/dev/null 2>&1; then
      # Per-path -exec (never batched): find chmods each matched directory before reading its
      # entries, so a local user with write access cannot swap a child for a symlink between
      # find's lstat and the chmod — every ancestor is already hardened by then. -type d/f
      # keeps pre-planted symlinks out of the match set.
      find "$dir" -xdev \( -type d -o -type f \) \( -perm -020 -o -perm -002 \) -exec chmod go-w {} \; || true
    fi

    sandbox="$dir/chrome-sandbox"
    # Never follow a planted symlink: chmod 4755 through one would set setuid-root elsewhere.
    if [ -f "$sandbox" ] && [ ! -L "$sandbox" ]; then
      # Why: packaged Linux installs must leave Chromium's sandbox helper usable
      # on hosts where unprivileged user namespaces are unavailable.
      chmod 4755 "$sandbox" || true
    fi

    if [ -d "$dir/resources" ] && [ ! -L "$dir/resources" ]; then
      if [ -z "$install_dir" ] && [ -f "$dir/resources/package-type" ] && [ ! -L "$dir/resources/package-type" ]; then
        install_dir="$dir"
      fi
      shim="$dir/resources/bin/orca-ide"
      if [ -d "$dir/resources/bin" ] && [ ! -L "$dir/resources/bin" ] &&
        [ -f "$shim" ] && [ ! -L "$shim" ] && [ -x "$shim" ]; then
        # Only manage our own symlink; never clobber an unrelated /usr/bin/orca-ide.
        if { [ ! -e "$link" ] && [ ! -L "$link" ]; } || is_owned_link; then
          ln -sfn -- "$shim" "$link"
        fi
        install_dir="$dir"
        break
      fi
    fi
  elif [ -L "$dir" ]; then
    echo "orca-ide: $dir is a symlink; skipping sandbox and CLI setup" >&2
  fi
done

MANAGED_REPO_MARKER="# Managed by Orca"

is_trusted_dir() {
  local target="$1"
  local parent grandparent
  parent="$(dirname "$target")"
  grandparent="$(dirname "$parent")"
  [ -d "$grandparent" ] && [ ! -L "$grandparent" ] && [ -O "$grandparent" ] &&
    [ -d "$parent" ] && [ ! -L "$parent" ] && [ -O "$parent" ] &&
    [ -d "$target" ] && [ ! -L "$target" ] && [ -O "$target" ]
}

ensure_safe_dir() {
  local target="$1"
  local parent grandparent d
  parent="$(dirname "$target")"
  grandparent="$(dirname "$parent")"
  for d in "$grandparent" "$parent" "$target"; do
    [ ! -L "$d" ] || return 1
    if [ -e "$d" ]; then
      [ -d "$d" ] && [ -O "$d" ] || return 1
    fi
  done
  if [ ! -d "$target" ]; then
    mkdir -p "$target" || return 1
  fi
  is_trusted_dir "$target"
}

is_managed_repo_file() {
  local target="$1"
  [ -f "$target" ] && [ ! -L "$target" ] && grep -Fqx "$MANAGED_REPO_MARKER" "$target" 2>/dev/null
}

read_packaged_version() {
  local root_dir="$1"
  local unpacked="$root_dir/resources/app.asar.unpacked"
  local out_dir="$unpacked/out"
  local pkg_json="$out_dir/package.json"
  [ -d "$unpacked" ] && [ ! -L "$unpacked" ] || return 1
  [ -d "$out_dir" ] && [ ! -L "$out_dir" ] || return 1
  [ -f "$pkg_json" ] && [ ! -L "$pkg_json" ] || return 1
  sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$pkg_json" 2>/dev/null | head -n 1
}

is_stable_package_version() {
  local version="$1"
  case "$version" in
    *[!0-9.]* | "" | .* | *. | *..*) return 1 ;;
    *.*.*)
      local rest="${version#*.}"
      case "$rest" in
        *.*.*) return 1 ;;
        *.*) return 0 ;;
        *) return 1 ;;
      esac
      ;;
    *) return 1 ;;
  esac
}

safe_install_file() {
  local src="$1"
  local dest="$2"
  local dest_dir tmp
  dest_dir="$(dirname "$dest")"
  ensure_safe_dir "$dest_dir" || return 1
  [ ! -L "$dest" ] && [ ! -d "$dest" ] || return 1
  tmp="$(mktemp "$dest_dir/.orca-ide.XXXXXX" 2>/dev/null)" || return 1
  if [ "$src" = "-" ]; then
    if ! cat > "$tmp"; then
      rm -f "$tmp"
      return 1
    fi
  else
    if [ ! -f "$src" ] || [ -L "$src" ] || ! cp "$src" "$tmp"; then
      rm -f "$tmp"
      return 1
    fi
  fi
  if ! chmod 0644 "$tmp" || ! mv -f "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
}

has_existing_apt_source() {
  local source_parts="$1"
  local sources_list="$2"
  local keyring="$3"
  local src_file
  for src_file in "${source_parts}"*.list "${source_parts}"*.sources "$sources_list"; do
    [ -f "$src_file" ] || continue
    # Match active and commented declarations or shared keyring references so installs never override an admin's setup.
    if grep -Eiq '(^|[[:space:]:=#])https?://downloads\.orca\.dev/apt(/|[[:space:]]|$)' "$src_file" 2>/dev/null ||
      grep -Fq "$keyring" "$src_file" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

has_existing_rpm_repo() {
  local keyring="$1"
  local repo_file
  for repo_file in /etc/yum.repos.d/*.repo /etc/zypp/repos.d/*.repo; do
    [ -f "$repo_file" ] || continue
    # Match active and commented declarations or shared keyring references across both RPM repo dirs.
    if grep -Eiq '(^|[[:space:]=,#;])https?://downloads\.orca\.dev/rpm(/|[[:space:]]|$)' "$repo_file" 2>/dev/null ||
      grep -Fq "$keyring" "$repo_file" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

has_conflicting_existing_key() {
  local key_src="$1"
  local key_dest="$2"
  if [ ! -e "$key_dest" ] && [ ! -L "$key_dest" ]; then
    return 1
  fi
  if [ ! -f "$key_dest" ] || [ -L "$key_dest" ]; then
    return 0
  fi
  ! cmp -s "$key_src" "$key_dest" 2>/dev/null
}

register_deb_repo() {
  local pkg_dir="$1"
  local action="$2"
  case "$action" in
    "" | configure) ;;
    *) return 0 ;;
  esac

  local key_src="$pkg_dir/orca-archive-keyring.gpg"
  [ -f "$key_src" ] && [ ! -L "$key_src" ] || return 0

  local apt_source_parts="/etc/apt/sources.list.d/"
  local apt_sources_list="/etc/apt/sources.list"
  if command -v apt-config >/dev/null 2>&1; then
    local apt_cfg
    apt_cfg="$(apt-config shell apt_source_parts Dir::Etc::sourceparts/d apt_sources_list Dir::Etc::sourcelist/f 2>/dev/null || true)"
    if [ -n "$apt_cfg" ]; then
      eval "$apt_cfg"
    fi
  fi
  apt_source_parts="${apt_source_parts%/}/"
  local source_dir="${apt_source_parts%/}"
  local sources_file="${apt_source_parts}orca-ide.sources"
  local legacy_list="${apt_source_parts}orca-ide.list"

  local keyring="/usr/share/keyrings/orca-ide.gpg"

  is_trusted_dir "$source_dir" || return 0

  if [ -e "$sources_file" ] || [ -L "$sources_file" ]; then
    # Refresh the keyring on upgrades only when the repo file is Orca-managed.
    if is_managed_repo_file "$sources_file"; then
      safe_install_file "$key_src" "$keyring" || true
    fi
    return 0
  fi
  if [ -e "$legacy_list" ] || [ -L "$legacy_list" ]; then
    return 0
  fi
  if has_existing_apt_source "$apt_source_parts" "$apt_sources_list" "$keyring"; then
    return 0
  fi
  if has_conflicting_existing_key "$key_src" "$keyring"; then
    return 0
  fi

  safe_install_file "$key_src" "$keyring" || return 0

  local deb_arch=""
  if command -v dpkg >/dev/null 2>&1; then
    deb_arch="$(dpkg --print-architecture 2>/dev/null || true)"
  fi
  if [ -z "$deb_arch" ]; then
    case "$(uname -m 2>/dev/null || true)" in
      x86_64 | amd64) deb_arch="amd64" ;;
      aarch64 | arm64) deb_arch="arm64" ;;
    esac
  fi

  {
    printf '%s\n' "### THIS FILE IS AUTOMATICALLY CONFIGURED ###"
    printf '%s\n' "$MANAGED_REPO_MARKER"
    printf '%s\n' "# You may comment out or disable this entry; upgrades will preserve your changes."
    printf '%s\n' "Types: deb"
    printf '%s\n' "URIs: https://downloads.orca.dev/apt"
    printf '%s\n' "Suites: stable"
    printf '%s\n' "Components: main"
    if [ -n "$deb_arch" ]; then
      printf '%s\n' "Architectures: $deb_arch"
    fi
    printf '%s\n' "Signed-By: /usr/share/keyrings/orca-ide.gpg"
  } | safe_install_file - "$sources_file"
}

register_rpm_repo() {
  local pkg_dir="$1"
  local action="$2"
  case "$action" in
    "" | [1-9]*) ;;
    *) return 0 ;;
  esac

  local key_src="$pkg_dir/orca-archive-keyring.asc"
  [ -f "$key_src" ] && [ ! -L "$key_src" ] || return 0

  local rpm_mgr=""
  local repo_dir=""
  if [ -d "/etc/zypp/repos.d" ] &&
    { command -v zypper >/dev/null 2>&1 || [ ! -d "/etc/yum.repos.d" ]; }; then
    rpm_mgr="zypp"
    repo_dir="/etc/zypp/repos.d"
  elif [ -d "/etc/yum.repos.d" ]; then
    rpm_mgr="yum"
    repo_dir="/etc/yum.repos.d"
  else
    return 0
  fi

  is_trusted_dir "$repo_dir" || return 0

  local repo_file="$repo_dir/orca-ide.repo"
  local keyring="/etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide"
  if [ -e "$repo_file" ] || [ -L "$repo_file" ]; then
    # Refresh the keyring on upgrades only when the repo file is Orca-managed.
    if is_managed_repo_file "$repo_file"; then
      safe_install_file "$key_src" "$keyring" || true
    fi
    return 0
  fi

  local other_repo_dir="/etc/yum.repos.d"
  if [ "$rpm_mgr" = "yum" ]; then
    other_repo_dir="/etc/zypp/repos.d"
  fi
  if is_trusted_dir "$other_repo_dir" && is_managed_repo_file "$other_repo_dir/orca-ide.repo"; then
    safe_install_file "$key_src" "$keyring" || true
    return 0
  fi

  if has_existing_rpm_repo "$keyring"; then
    return 0
  fi
  if has_conflicting_existing_key "$key_src" "$keyring"; then
    return 0
  fi

  safe_install_file "$key_src" "$keyring" || return 0

  if [ "$rpm_mgr" = "zypp" ]; then
    {
      printf '%s\n' "$MANAGED_REPO_MARKER"
      cat <<'EOF'
[orca-ide]
name=Orca
type=rpm-md
baseurl=https://downloads.orca.dev/rpm/stable
enabled=1
autorefresh=1
gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide
keeppackages=0
EOF
    } | safe_install_file - "$repo_file"
  else
    {
      printf '%s\n' "$MANAGED_REPO_MARKER"
      cat <<'EOF'
[orca-ide]
name=Orca
baseurl=https://downloads.orca.dev/rpm/stable
enabled=1
gpgcheck=1
gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide
EOF
    } | safe_install_file - "$repo_file"
  fi
}

register_linux_repo() {
  local root_dir="$1"
  local action="$2"
  local pkg_type_file="$root_dir/resources/package-type"
  local pkg_dir="$root_dir/resources/linux/packaging"
  [ -f "$pkg_type_file" ] && [ ! -L "$pkg_type_file" ] || return 0
  [ -d "$root_dir/resources/linux" ] && [ ! -L "$root_dir/resources/linux" ] || return 0
  [ -d "$pkg_dir" ] && [ ! -L "$pkg_dir" ] || return 0

  # Restrict new repository registration to stable releases (X.Y.Z without prerelease suffix).
  local pkg_version
  pkg_version="$(read_packaged_version "$root_dir" || true)"
  is_stable_package_version "$pkg_version" || return 0

  local pkg_type=""
  IFS= read -r pkg_type < "$pkg_type_file" || true
  pkg_type="$(printf '%s' "$pkg_type" | tr -d '[:space:]')"
  case "$pkg_type" in
    deb) register_deb_repo "$pkg_dir" "$action" ;;
    rpm) register_rpm_repo "$pkg_dir" "$action" ;;
  esac
}

if [ "${ORCA_ADD_REPOSITORY:-1}" != "0" ] && [ -n "$install_dir" ]; then
  ( register_linux_repo "$install_dir" "${1-}" ) || true
fi

exit 0
