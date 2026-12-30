#!/bin/bash
set -euo pipefail

cd "$PODS_TARGET_SRCROOT/../go"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/local/go/bin"
compiler="$(xcrun --sdk "$PLATFORM_NAME" -f clang)"
export CGO_ENABLED=1 GOOS=ios CC="\"$compiler\""
sdk="$(xcrun --sdk "$PLATFORM_NAME" --show-sdk-path)"
suffix=""
if [[ "$PLATFORM_NAME" == iphonesimulator ]]; then suffix="-simulator"; fi

archives=()
for arch in $ARCHS; do
  export GOARCH="${arch/x86_64/amd64}"
  export CGO_CFLAGS="-isysroot \"$sdk\" -target ${arch}-apple-ios${IPHONEOS_DEPLOYMENT_TARGET}${suffix}"
  export CGO_LDFLAGS="$CGO_CFLAGS"
  archive="$DERIVED_FILE_DIR/tailnet-$arch.a"
  go build -mod=readonly -trimpath -tags ts_omit_logtail -ldflags="-s -w" -buildmode=c-archive -o "$archive" .
  archives+=("$archive")
done
xcrun lipo -create "${archives[@]}" -output "$DERIVED_FILE_DIR/libOrcaTailnet.a"
