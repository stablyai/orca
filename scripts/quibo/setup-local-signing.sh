#!/usr/bin/env bash
# Creates a stable self-signed code-signing identity "Quibo Local Signing" in the login keychain.
# Local builds signed with it keep the same designated requirement and team-style OU across rebuilds,
# so macOS Keychain does not prompt again for "Quibo Safe Storage" after every rebuild.
set -euo pipefail
NAME="Quibo Local Signing"
KC="$HOME/Library/Keychains/login.keychain-db"
if security find-certificate -c "$NAME" "$KC" >/dev/null 2>&1; then
  echo "Identity already present: $NAME"; exit 0
fi
dir="$(mktemp -d)"; trap 'rm -rf "$dir"' EXIT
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
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout "$dir/key.pem" -out "$dir/cert.pem" -config "$dir/cfg" >/dev/null 2>&1
pw="$(openssl rand -hex 16)"
openssl pkcs12 -export -legacy -inkey "$dir/key.pem" -in "$dir/cert.pem" -name "$NAME" -out "$dir/id.p12" -passout "pass:$pw" 2>/dev/null   || openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" -name "$NAME" -out "$dir/id.p12" -passout "pass:$pw"
security import "$dir/id.p12" -k "$KC" -P "$pw" -T /usr/bin/codesign -T /usr/bin/security
echo "Created $NAME. Use: QUIBO_SIGN_IDENTITY=\"$NAME\" scripts/build-local-mac.sh"
