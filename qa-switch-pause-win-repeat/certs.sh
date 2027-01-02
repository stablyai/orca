#!/bin/bash
# <run>/tmp/usage-proxy.crt is the CA the programs trust; leaf.* is what the local proxy presents.
export MSYS_NO_PATHCONV=1
cd "$1/tmp" || exit 1
printf 'basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:api.anthropic.com,DNS:chatgpt.com,DNS:auth.openai.com,DNS:platform.claude.com,DNS:console.anthropic.com,DNS:claude.ai,DNS:claude.com\n' >leaf.ext
set -e
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout ca.key -out usage-proxy.crt -subj /CN=local-ca -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj /CN=local 2>/dev/null
openssl x509 -req -in leaf.csr -CA usage-proxy.crt -CAkey ca.key -CAcreateserial -days 2 -out leaf.crt -extfile leaf.ext 2>/dev/null
