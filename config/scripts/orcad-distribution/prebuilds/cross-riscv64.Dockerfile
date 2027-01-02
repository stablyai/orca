# syntax=docker/dockerfile:1
# Cross toolchain for the linux-riscv64-glibc server slot (build-orcad-prebuilds-cross.mjs). Neither GitHub-hosted
# runners nor nodejs.org publish riscv64 artifacts, so the slot's addons and helpers compile here against Debian's
# riscv64 glibc 2.36 sysroot, which sits below the 2.38 the pinned riscv64 Node itself needs, and cargo links the
# Rust PTY host with the same compiler. A real sysroot matters: zig's glibc model folds -lutil into libc.so.6 and
# reads gyp's -march=rv64gc as a CPU name, and node-pty must keep libutil.so.1 for cfsetispeed before glibc 2.42.
# node-gyp derives OS flags from the host, so this is a Linux image; it builds on x86_64 and arm64 Docker hosts alike.
FROM node:24-bookworm
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      binutils \
      ca-certificates \
      curl \
      gcc-riscv64-linux-gnu \
      g++-riscv64-linux-gnu \
      libc6-riscv64-cross \
      xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 # rustup only: native/rust-toolchain.toml selects the pinned Rust inside the crate, and rustup adds the target std.
 && curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none \
 && chmod -R a+rwX /usr/local/cargo /usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH
