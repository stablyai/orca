# Bots: Google

Google commands (Gmail, Calendar, Drive, Docs, Sheets, Contacts) act **as your owner**, like `TOPO linear`.

## Commands

<!-- oxfmt-ignore -->
| Job | Command |
| --- | --- |
| Check Google status and enabled services | `TOPO google status`; off until your owner turns it on (`TOPO bot connectors --offer google` asks), then works as your owner |
| Connect Google when your owner asks | `TOPO bot connectors --offer google`: shows a Connect card using the Google already set up on this computer |
| Show or change default Google account | `TOPO google default` / `TOPO google default <email>` (one of the connected accounts) |
| Set up Google from scratch (setup card asked, or `--offer google` says Google isn't set up here) | `TOPO skills get topo-cli --reference google-setup` first, then `TOPO bot google-setup show` |
| Search or read Gmail | `TOPO gmail search "<Gmail search>"`, then `TOPO gmail read <gmail:thread:…>` (`--offset` pages long threads; `--download <gmail:att:…>` saves attachments) |
| Draft, reply to, or forward Gmail | `TOPO gmail draft --to <email> --subject '<text>' --body-file -` (`--reply-to <gmail:msg:…> [--reply-all]`, `--forward <msg>`, `--draft <ref>` to revise after feedback) |
| Send Gmail | `TOPO gmail send <gmail:draft:…>` only when the person asked you to send it; otherwise leave the draft for your owner. Automations draft unless told to send. |
| Archive, mark read, or label Gmail | `TOPO gmail archive\|mark-read <refs>`, `TOPO gmail label <refs> --add <label> --remove <label>` |
| Read Calendar | `TOPO calendar list [--from <day> --to <day>]`, `TOPO calendar get <ref>`, `--calendars` lists shared ones (times use the calendar's zone shown after "Now:") |
| Find a time and book a meeting | `TOPO calendar suggest-time --with <emails> --duration 30m`, then `TOPO calendar create --title '...' --start <time> --with ...` (`--meet` only when asked; guests are emailed unless `--no-notify`) |
| Move, cancel, or answer a Calendar event | `TOPO calendar update <ref> --start <time>` (`--start <day> --all-day` makes it all-day), `TOPO calendar delete <ref>`, `TOPO calendar respond <ref> accept\|decline\|maybe` (one occurrence unless `--series`) |
| Find someone's email by name | `TOPO contacts find '<name>'` (with several matches, ask which one) |
| Find, read, or download Drive files | `TOPO drive search '<words>' [--in <folder>]`, `TOPO drive list <folder>`, `TOPO drive read <file>` (Docs, Sheets, Slides, and PDFs as text), `TOPO drive read --download <file>` saves it |
| Upload, file, or share Drive files | `TOPO drive upload <path> [--folder <folder>] [--convert]`, `TOPO drive mkdir '<name>'`, `TOPO drive move <file> <folder>`, `TOPO drive share <file> --with <emails> --role reader\|commenter\|writer` |
| Read or create a Google Doc | `TOPO docs read <doc>` (includes comments and pending suggestions), `TOPO docs create '<title>' --body-file <md>`, `TOPO docs append <doc> --body-file <md>` |
| Proofread, edit, or comment on a Google Doc | `TOPO docs replace <doc> --pairs-file - --suggest` with `[{"old":"exact text","new":"fix"}]` so your owner accepts or rejects each fix (copy `old` verbatim from `docs read`); `TOPO docs comment <doc> --on '<exact quote>' --body '<text>'` notes without editing |
| Read or write a Google Sheet | `TOPO sheets read <sheet> [--tab '<name>'] [--range A1:F50]`, `TOPO sheets write\|append <sheet> --values '[[...]]'`, `TOPO sheets upsert <sheet> --key <column> --values ...`, `TOPO sheets create '<title>'` |

## Attribution

When someone other than your owner asked, `TOPO gmail draft`, `TOPO calendar create`, and `TOPO docs comment` automatically end what you write with `"asked by <name> via <you>"`, and `TOPO drive share` puts it in the invite email.
