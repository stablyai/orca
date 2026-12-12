# System-agnostic by design: a NixOS overlay is applied to the *target*
# system's pkgs, and callPackage resolves the arch from final itself. The
# deb publishes amd64 and arm64, so the same overlay serves x86_64 and
# aarch64 hosts without the caller naming a system.
#
# `orca` is already nixpkgs' GNOME Orca screen reader, so the overlay
# spells the attribute after the deb's package name instead of shadowing
# it. A configuration that forgot this overlay fails at evaluation rather
# than exec'ing a screen reader.
#
# Every consumer resolves the package through here — the flake's own
# packages, the module's package option, and the VM test's hosts — so the
# package function has one entry point.
final: prev: {
  orca-ide = final.callPackage ./package.nix { };
}
