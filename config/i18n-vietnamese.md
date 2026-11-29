# Vietnamese (vi) UI Glossary and Style

Catalog: `src/renderer/src/i18n/locales/vi.json` (desktop) and `mobile/src/i18n/locales/vi.json` (mobile). Missing keys fall back to English at runtime. System detection maps `vi`, `vi-VN` and POSIX tags such as `vi_VN.UTF-8` to `vi`.

## Voice

- Avoid addressing the user where a neutral phrasing reads naturally: `Chọn branch`, `Không tìm thấy worktree nào`, `Không thể lưu tệp.`
- When a sentence must address the user, use `bạn` consistently. Never use `quý khách` or `mày`.
- Buttons, menu items and commands are short verb phrases: `Mở`, `Lưu`, `Xóa`, `Gỡ`, `Thử lại`, `Hủy`, `Đóng`, `Sao chép`.
- Failures: `Không thể tải …` in sentences, `Tải thất bại` in short labels.
- Confirmations are questions: `Đóng cửa sổ?`, `Xóa worktree?`
- Vietnamese uses sentence case. Capitalize only the first word, proper nouns, brand names and acronyms, even when the English label uses title case.
- Labels have no final period. Use `…`, not `...`. Use `“…”` in prose; keep backticks and code quoting as in the source.
- Use the modern tone-mark placement consistently (`hóa`, `hủy`, `thủy`, `xóa`), not `hoá`, `huỷ`, `xoá`.
- Vietnamese has no grammatical plural. Plural families still ship only `_other` (CLDR `vi` has one category); keep `{{count}}` wherever the English form has it.

## Terms

Keep Git and developer terms that Vietnamese developers use in English, lowercase in running text unless they start a sentence.

| English                      | Vietnamese                              | Note                                           |
| ---------------------------- | --------------------------------------- | ---------------------------------------------- |
| worktree                     | worktree                                | Distinct from workspace.                       |
| workspace                    | không gian làm việc                     |                                                |
| repository / repo            | repository / repo                       |                                                |
| branch / base branch         | branch / branch gốc                     |                                                |
| commit                       | commit                                  | Verb: `commit`.                                |
| pull request / PR            | pull request / PR                       | `merge request` stays `merge request`.         |
| merge, rebase, diff, stash   | merge, rebase, diff, stash              |                                                |
| checkout                     | checkout                                |                                                |
| push / pull / fetch          | push / pull / fetch                     |                                                |
| remote (Git) / remote host   | remote / máy chủ từ xa                  |                                                |
| issue                        | issue                                   |                                                |
| review / code review         | review / review code                    |                                                |
| check (CI)                   | check                                   |                                                |
| label (issue/PR)             | nhãn                                    |                                                |
| source control               | quản lý mã nguồn                        |                                                |
| agent                        | agent                                   |                                                |
| chat / prompt                | chat / prompt                           |                                                |
| skill / plugin / hook        | skill / plugin / hook                   |                                                |
| session                      | phiên                                   |                                                |
| terminal / shell             | terminal / shell                        |                                                |
| tab                          | tab                                     | The keyboard key stays `Tab`.                  |
| pane / panel                 | ô / bảng                                | Split pane: `Chia ô`. Keep the terms distinct. |
| sidebar / status bar         | thanh bên / thanh trạng thái            |                                                |
| editor / browser             | trình soạn thảo / trình duyệt           |                                                |
| command palette / quick open | bảng lệnh / mở nhanh                    |                                                |
| file / folder / directory    | tệp / thư mục / thư mục                 |                                                |
| project                      | dự án                                   |                                                |
| host / server / SSH host     | máy chủ / máy chủ / máy chủ SSH         |                                                |
| automation / task            | tự động hóa / tác vụ                    |                                                |
| settings                     | cài đặt                                 |                                                |
| shortcut / keybinding        | phím tắt / tổ hợp phím                  |                                                |
| sign in / sign out           | đăng nhập / đăng xuất                   |                                                |
| account / provider / model   | tài khoản / nhà cung cấp / mô hình      |                                                |
| token (LLM or auth)          | token                                   |                                                |
| usage / quota / rate limit   | mức sử dụng / hạn mức / giới hạn tốc độ |                                                |
| credits / balance            | credit / số dư                          |                                                |
| notification                 | thông báo                               |                                                |
| delete / remove              | xóa / gỡ                                | Keep the two terms distinct.                   |
| enable / disable / default   | bật / tắt / mặc định                    |                                                |
| pin / unread / archive       | ghim / chưa đọc / lưu trữ               |                                                |
| environment / sandbox        | môi trường / sandbox                    |                                                |
| dictation                    | đọc chính tả                            |                                                |
| clipboard                    | bộ nhớ tạm                              |                                                |
| port forwarding              | chuyển tiếp cổng                        |                                                |

Do not translate placeholders (`{{value0}}`), markup, commands, paths, keyboard keys, product names (Orca, GitHub, Claude, Codex…) or labels that belong to another product's UI.

## Sources and credit

`vi.json` merges, in priority order: reviewed hand translations, the community pack "Tiếng Việt cho Orca" (`dohaidang.vietnamese` 1.2.0, © 2026 Do Hai Dang, MIT License) with its terms normalized to this glossary, and glossary-normalized machine translation.

Strings taken from the community pack are used under its license:

```text
MIT License

Copyright (c) 2026 Do Hai Dang

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
