# Bundled opencc-js notices

Orca converts dictated Chinese to Taiwan Traditional Chinese with `opencc-js` (1.4.2,
<https://github.com/nk2028/opencc-js>).

- opencc-js: MIT License (`LICENSE`).
- Its dictionary data, generated from opencc-data (<https://github.com/nk2028/opencc-data>):
  Apache License, Version 2.0 (`Apache-2.0.txt`, `THIRD_PARTY_LICENSES.md`).

The library ships unmodified in its own lazily loaded main-process chunk
(`packed-backend-lazy-dictation-chinese` under `out/main/chunks/`), loaded only when
dictation writes Traditional Chinese.
