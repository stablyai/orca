# Bundled heic-to notices

Orca converts HEIC/HEIF photos attached to a chat into JPEG with `heic-to` (1.6.7,
<https://github.com/hoppergee/heic-to>). Its build compiles libheif
(<https://github.com/strukturag/libheif>) and libde265
(<https://github.com/strukturag/libde265>) to JavaScript and WebAssembly.

- heic-to: GNU Lesser General Public License v3.0 or later (`LICENSE`).
- libheif and libde265: GNU Lesser General Public License v3.0.
- The LGPL incorporates the GNU General Public License v3.0 (`GPL-3.0.txt`).

The library ships unmodified as its own lazily loaded renderer chunk (the `heic-to`
chunk under `out/renderer/assets/`), loaded only when a HEIC image is attached. You
may replace that chunk with a modified build of heic-to that keeps the same exports.
Source for every version is available at the repositories above.
