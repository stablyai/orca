# Bundled Noto Color Emoji notices

Orca bundles Noto Color Emoji 2.057 (<https://github.com/googlefonts/noto-emoji>), Copyright 2022
Google Inc., under the SIL Open Font License, Version 1.1 (`LICENSE`). Chat uses it on macOS when the
system emoji font draws blank.

`src/renderer/src/assets/fonts/NotoColorEmoji-COLRv1.woff2` is Google's file converted to WOFF2, with
its glyphs unchanged:

- Release: `v2026-09-24-unicode18_0` (commit `e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e`)
- Source: <https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/2D/fonts/Noto-COLRv1.ttf>
- Source SHA-256: `b8e25ea68db82f9e4d0aee921f4420be2be39887bd5c893a2ad98710531f9d0c`
- WOFF2 SHA-256: `188b2b5de8d1216e807b6222a0a467832fc790a82522600b6f10853252e7cebb`

To rebuild it from the downloaded source:

```sh
uv run --no-project --with fonttools==4.69.1 --with brotli==1.2.0 \
  fonttools ttLib.woff2 compress -o NotoColorEmoji-COLRv1.woff2 Noto-COLRv1.ttf
```
