cask "orca-linux" do
  arch arm: "-arm64"

  version "1.4.313"
  sha256 arm64_linux:  "edc2eb583f548c24fd09ce61c40bb0bb6990347f61736df6b616839f9994b905",
         x86_64_linux: "280d0fbf7e77921cd923b10528c0281a5415d3db15b9a3bfa8582971806448ff"

  url "https://github.com/stablyai/orca/releases/download/v#{version}/orca-linux#{arch}.AppImage"
  name "Orca"
  desc "IDE for orchestrating AI coding agents across terminals and worktrees"
  homepage "https://orca.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on :linux

  binary "squashfs-root/AppRun", target: "orca-ide"
  # Orca's CLI launcher, as the macOS cask links Resources/bin/orca.
  binary "squashfs-root/resources/bin/orca-ide", target: "orca"
  artifact "squashfs-root/orca-ide.desktop",
           target: "#{Dir.home}/.local/share/applications/orca-ide.desktop"
  artifact "squashfs-root/usr/share/icons/hicolor/512x512/apps/orca-ide.png",
           target: "#{Dir.home}/.local/share/icons/hicolor/512x512/apps/orca-ide.png"

  preflight_steps do
    # Extracted, so no FUSE is needed and brew owns the files it links.
    run "/bin/sh", args:  ["-c",
                           "chmod +x orca-linux*.AppImage && " \
                           "./orca-linux*.AppImage --appimage-extract >/dev/null && " \
                           "rm -f orca-linux*.AppImage"],
                   base:  :staged_path,
                   chdir: "{{staged_path}}"
    mkdir_p ".local/share/applications", base: :home
    mkdir_p ".local/share/icons/hicolor/512x512/apps", base: :home
    run "/bin/sed", args: ["-i", "s|^Exec=.*|Exec={{HOMEBREW_PREFIX}}/bin/orca-ide %U|",
                           "{{staged_path}}/squashfs-root/orca-ide.desktop"]
  end

  zap trash: [
    "~/.config/Orca",
    "~/.orca",
  ]
end
