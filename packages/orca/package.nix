# Orca, packaged from the released .deb.
#
# The layout follows numtide/llm-agents.nix's packages/orca: keep upstream's
# opt/Orca tree so the bundled libs, resources/ and app.asar.unpacked all
# resolve relative to the binary, and wrap the two entry points rather than
# symlinking them raw.
{
  lib,
  stdenvNoCC,
  fetchurl,
  autoPatchelfHook,
  bintools,
  makeWrapper,
  gobject-introspection,
  wrapGAppsHook3,
  copyDesktopItems,
  makeDesktopItem,
  python3,
  versionCheckHook,

  adwaita-icon-theme,
  alsa-lib,
  at-spi2-atk,
  at-spi2-core,
  atk,
  cairo,
  cups,
  dbus,
  expat,
  gcc-unwrapped,
  glib,
  gsettings-desktop-schemas,
  gtk3,
  libX11,
  libXcomposite,
  libXcursor,
  libXdamage,
  libXext,
  libXfixes,
  libXrandr,
  libXScrnSaver,
  libXtst,
  libxcb,
  libxkbcommon,
  libgbm,
  libglvnd,
  libuuid,
  libnotify,
  libpulseaudio,
  libsecret,
  libayatana-appindicator,
  nspr,
  nss,
  pango,
  pipewire,
  wayland,

  # libs-only systemd, to avoid pulling the whole systemd closure.
  systemdLibs,

  # `orca serve` and the computer-use surface shell out to these; the deb
  # declares them as Depends.
  coreutils,
  git,
  openssh,
  which,
  wl-clipboard,
  xclip,
  xdg-utils,
  xdotool,
  xvfb,
  xvfb-run,
}:

let
  hashes = lib.importJSON ./hashes.json;

  # numtide declares its own per-platform source; here the two Linux arches are
  # the only ones the NixOS module runs on, so the mapping is inline.
  systems = {
    x86_64-linux = {
      suffix = "_amd64.deb";
      hash = hashes.hashes.x86_64-linux;
    };
    aarch64-linux = {
      suffix = "_arm64.deb";
      hash = hashes.hashes.aarch64-linux;
    };
  };

  current = systems.${stdenvNoCC.hostPlatform.system} or null;

  computerUsePython = python3.withPackages (ps: [ ps.pygobject3 ]);

  runtimeTools = [
    coreutils
    git
    openssh
    python3
    which
    wl-clipboard
    xclip
    xdg-utils
    xdotool
    xvfb
    xvfb-run
  ];

  desktopItem = makeDesktopItem {
    name = "orca-ide";
    desktopName = "Orca";
    genericName = "Agentic Development Environment";
    comment = "Next-gen IDE for parallel agentic development";
    exec = "orca-ide %U";
    icon = "orca-ide";
    categories = [ "Development" ];
    # Electron reports WM_CLASS=orca even though the executable is orca-ide,
    # so docks only group the window with this exact value.
    startupWMClass = "orca";
    mimeTypes = [
      "text/markdown"
      "text/csv"
      "text/tab-separated-values"
      "x-scheme-handler/orca"
    ];
  };

  version = hashes.version;
  src = fetchurl {
    url = "https://github.com/stablyai/orca/releases/download/v${version}/orca-ide_${version}${current.suffix}";
    hash = current.hash;
  };
in
assert
  current != null
  || throw "orca: ${stdenvNoCC.hostPlatform.system} is not packaged; the releases publish amd64 and arm64 debs.";
# The module passes --allow-public / --refuse-public, which the CLI only
# parses from this release on: an older pin boots into `Unknown flag` on
# every start. The floor fails at evaluation; prose cannot.
assert
  lib.versionAtLeast hashes.version "1.4.255"
  || throw "orca: ${hashes.version} is below the v1.4.255 floor — orca serve would refuse --allow-public/--refuse-public. Update packages/orca/hashes.json.";

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "orca";
  inherit version src;

  nativeBuildInputs = [
    autoPatchelfHook
    bintools
    copyDesktopItems
    gobject-introspection
    makeWrapper
    wrapGAppsHook3
  ];

  buildInputs = [
    adwaita-icon-theme
    alsa-lib
    at-spi2-atk
    at-spi2-core
    atk
    cairo
    cups
    dbus
    expat
    gcc-unwrapped.lib
    glib
    gsettings-desktop-schemas
    gtk3
    libX11
    libXcomposite
    libXcursor
    libXdamage
    libXext
    libXfixes
    libXrandr
    libXScrnSaver
    libXtst
    libxcb
    libxkbcommon
    libgbm
    libuuid
    libayatana-appindicator
    libnotify
    libpulseaudio
    libsecret
    nspr
    nss
    pango
    pipewire
    systemdLibs
    wayland
  ];

  # dlopen()ed at runtime, so not discoverable from DT_NEEDED; listing them
  # here puts them on the RUNPATH. libglvnd is the exception and goes on the
  # wrapper's LD_LIBRARY_PATH instead: ANGLE's bundled libEGL.so dlopen()s the
  # native libEGL.so.1, and RUNPATH on that object alone does not survive
  # fixup, so without it Chromium falls back to SwiftShader and the WebGL
  # terminal renderer runs on the CPU.
  runtimeDependencies = [
    gtk3
    libayatana-appindicator
    libnotify
    libpulseaudio
    libsecret
    libXcursor
    libXScrnSaver
    libXtst
    pipewire
    wayland
    libuuid
  ];

  desktopItems = [ desktopItem ];

  unpackPhase = ''
    runHook preUnpack
    ${lib.getExe' bintools "ar"} x $src
    tar xf data.tar.*
    runHook postUnpack
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib $out/bin $out/share
    cp -a opt/Orca $out/lib/Orca
    cp -a usr/share/icons $out/share/icons

    # chrome-sandbox needs setuid root, which a store path can never have.
    # Electron falls back to user namespaces, as it does for every other
    # prebuilt Electron app.
    rm -f $out/lib/Orca/chrome-sandbox

    chmod +x $out/lib/Orca/orca-ide $out/lib/Orca/resources/bin/orca-ide
    runHook postInstall
  '';

  dontWrapGApps = true;
  # orcad-template/targets holds per-platform daemon builds that Orca uploads
  # to remote hosts and verifies by sha256, so they must stay unpatched and
  # unstripped. resources/agent-browser-* is the same class of artifact: orcad
  # hashes it before preparing the browser slot, and a patchelf'd copy fails
  # the slot's checksum and drops serve onto the Electron fallback.
  dontStrip = true;
  dontAutoPatchelf = true;
  # koffi ships builds for both libcs and loads the one matching the host, so
  # the musl build is inert here — but patchelf tries to satisfy its libc
  # anyway and fails. Both packaged arches can carry it, so both musl libc
  # names are ignored (1.4.292 introduced the artifact).
  autoPatchelfIgnoreMissingDeps = "libc.musl-x86_64.so.1 libc.musl-aarch64.so.1";
  postFixup = ''
    autoPatchelf \
      $(find "$out/lib/Orca" -mindepth 1 -maxdepth 1 ! -name resources) \
      $(find "$out/lib/Orca/resources" -mindepth 1 -maxdepth 1 ! -name orcad-template ! -name 'agent-browser-*')

    # The computer-use provider runs through Python/GI so AT-SPI is available.
    makeWrapper "${lib.getExe computerUsePython}" "$out/libexec/orca-computer-use-python" \
      "''${gappsWrapperArgs[@]}"

    launcherArgs=(
      "''${gappsWrapperArgs[@]}"
      --prefix XDG_DATA_DIRS : "$XDG_ICON_DIRS"
      --suffix PATH : "${lib.makeBinPath runtimeTools}"
      --prefix LD_LIBRARY_PATH : "${lib.makeLibraryPath [ libglvnd ]}"
    )
    makeWrapper "$out/lib/Orca/orca-ide" "$out/bin/orca-ide" "''${launcherArgs[@]}"
    wrapProgram "$out/lib/Orca/resources/bin/orca-ide" "''${launcherArgs[@]}"

    # `orca` is the CLI: `orca serve` is the headless runtime server.
    ln -s "$out/lib/Orca/resources/bin/orca-ide" "$out/bin/orca"
  '';

  # The wrapper needs one manual step before it can be exec'd from a unit, and
  # it is the reason this package is not wrapped with dontWrapGApps: the app
  # refuses to run at all without the GApps environment.
  doInstallCheck = true;
  versionCheckProgram = "${placeholder "out"}/bin/orca";
  nativeInstallCheckInputs = [ versionCheckHook ];
  postInstallCheck = ''
    makeWrapper "${lib.getExe computerUsePython}" "$TMPDIR/check-computer-use-python" \
      "''${gappsWrapperArgs[@]}"
    "$TMPDIR/check-computer-use-python" -c '
    import gi
    gi.require_version("Atspi", "2.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import Atspi, Gdk, GdkPixbuf
    '
  '';

  meta = {
    description = "Agentic development environment for orchestrating parallel coding agents";
    homepage = "https://onorca.dev";
    changelog = "https://github.com/stablyai/orca/releases/tag/v${version}";
    license = lib.licenses.mit;
    sourceProvenance = with lib.sourceTypes; [ binaryNativeCode ];
    mainProgram = "orca-ide";
    platforms = builtins.attrNames systems;
  };
})
