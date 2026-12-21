#!/usr/bin/env bash
# Creates a stable self-signed code-signing identity "Quibo Local Signing" in a dedicated
# user keychain unlocked via a 0600 password file so local builds (including over SSH) keep
# the same designated requirement across rebuilds and avoid repeated "Quibo Safe Storage"
# Keychain prompts.
set -euo pipefail

NAME="${QUIBO_SIGN_IDENTITY:-Quibo Local Signing}"
KC="${QUIBO_SIGN_KEYCHAIN:-$HOME/Library/Keychains/quibo-signing.keychain-db}"
PASS_FILE="${QUIBO_SIGN_KEYCHAIN_PASS_FILE:-$HOME/.quibo-signing-keychain-pass}"

mkdir -p "$(dirname "$KC")"

if [[ ! -f "$PASS_FILE" ]]; then
  (
    umask 077
    openssl rand -hex 24 > "$PASS_FILE"
  )
fi
chmod 600 "$PASS_FILE"
KC_PASS="$(cat "$PASS_FILE")"

if [[ ! -f "$KC" ]]; then
  security create-keychain -p "$KC_PASS" "$KC"
fi
security unlock-keychain -p "$KC_PASS" "$KC"
security set-keychain-settings "$KC"

# Ensure the dedicated keychain is in the user search list without dropping existing keychains.
existing_kcs=()
while IFS= read -r line; do
  kc_entry="$(echo "$line" | sed -E 's/^[[:space:]]*"(.*)"[[:space:]]*$/\1/')"
  if [[ -n "$kc_entry" && "$kc_entry" != "$KC" ]]; then
    existing_kcs+=("$kc_entry")
  fi
done < <(security list-keychains -d user)
security list-keychains -d user -s "$KC" "${existing_kcs[@]}"

if security find-identity -p codesigning "$KC" 2>/dev/null | grep -Fq "\"$NAME\""; then
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KC_PASS" "$KC" >/dev/null
  echo "Identity already present in $KC: $NAME"
  exit 0
fi

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

cat > "$dir/cfg" <<EOF
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = $NAME
OU = QUIBOLOCAL
O = Quibo
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF

openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout "$dir/key.pem" -out "$dir/cert.pem" -config "$dir/cfg" >/dev/null 2>&1

p12_pw="$(openssl rand -hex 16)"
openssl pkcs12 -export -legacy -inkey "$dir/key.pem" -in "$dir/cert.pem" -name "$NAME" \
  -out "$dir/id.p12" -passout "pass:$p12_pw" 2>/dev/null \
  || openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" -name "$NAME" \
  -out "$dir/id.p12" -passout "pass:$p12_pw"

security import "$dir/id.p12" -k "$KC" -P "$p12_pw" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KC_PASS" "$KC" >/dev/null

echo "Created $NAME in $KC (password stored in $PASS_FILE with mode 0600)."
echo "Future scripts/build-local-mac.sh runs will unlock and use it automatically, including over SSH."
