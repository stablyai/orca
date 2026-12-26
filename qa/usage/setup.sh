#!/bin/bash
# as root: setup.sh <server.cjs> : a test CA in this distro's own store and a certificate for the redirected names
set -e
D=/opt/qa-usage; mkdir -p $D; cp "$1" $D/server.cjs; cd $D
openssl req -x509 -newkey rsa:2048 -nodes -days 3 -subj "/CN=QA throwaway CA" -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=api.anthropic.com" -keyout key.pem -out c.csr 2>/dev/null
printf 'subjectAltName=DNS:api.anthropic.com,DNS:console.anthropic.com,DNS:platform.claude.com,DNS:claude.ai\n' > ext
openssl x509 -req -in c.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3 -extfile ext -out cert.pem 2>/dev/null
cp ca.pem /usr/local/share/ca-certificates/qa-throwaway.crt; update-ca-certificates 2>&1 | tail -1
