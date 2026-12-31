# Bots: Google

Google commands (Gmail, Calendar, Drive, Docs, Sheets, Contacts) act **as your owner**, like `ORCA linear`.

## Commands

<!-- oxfmt-ignore -->
| Job | Command |
| --- | --- |
| Check Google status and enabled services | `ORCA google status`; off until your owner turns it on (`ORCA bot connectors --offer google` asks), then works as your owner |
| Connect Google when your owner asks | `ORCA bot connectors --offer google`: shows a Connect card using the Google already set up on this computer |
| Show or change default Google account | `ORCA google default` / `ORCA google default <email>` (one of the connected accounts) |
| Set up Google from scratch (setup card asked, or `--offer google` says Google isn't set up here) | `ORCA skills get orca-cli --reference google-setup` first, then `ORCA bot google-setup show` |
| Search or read Gmail | `ORCA gmail search "<Gmail search>"`, then `ORCA gmail read <gmail:thread:…>` (`--offset` pages long threads; `--download <gmail:att:…>` saves attachments). Search leaves out Spam and Trash: before you say a mail doesn't exist, search again with `in:anywhere` |
| Draft, reply to, or forward Gmail | `ORCA gmail draft --to <email> --subject '<text>' --body-file -` (`--reply-to <gmail:msg:…> [--reply-all]`, `--forward <msg>`, `--draft <ref>` to revise after feedback). `ORCA gmail trash-draft <ref>` moves a draft to Trash: only one you made that a new one replaces, or one the person wants gone |
| Send Gmail | `ORCA gmail send <gmail:draft:…>` only when the person asked you to send it; otherwise leave the draft for your owner. Automations draft unless told to send. |
| Archive, mark read, or label Gmail | `ORCA gmail archive\|mark-read <refs>`, `ORCA gmail label <refs> --add <label> --remove <label>` (not spam: `--add Inbox` takes mail out of Spam) |
| Read Calendar | `ORCA calendar list [--from <day> --to <day>]`, `ORCA calendar get <ref>`, `--calendars` lists shared ones (times use the calendar's zone shown after "Now:") |
| Find a time and book a meeting | `ORCA calendar suggest-time --with <emails> --duration 30m`, then `ORCA calendar create --title '...' --start <time> --with ...` (`--meet` only when asked; guests are emailed unless `--no-notify`) |
| Move, cancel, or answer a Calendar event | `ORCA calendar update <ref> --start <time>` (`--start <day> --all-day` makes it all-day), `ORCA calendar delete <ref>`, `ORCA calendar respond <ref> accept\|decline\|maybe` (one occurrence unless `--series`) |
| Change the time of a whole repeating event | `ORCA calendar update <occurrence ref> --start <that occurrence's day>T<new time> --series`: the series takes the new time and keeps its days (another day is refused). Check any occurrence changed on its own, which may not follow. A time without an offset is in the event's own zone, which can differ from the one `ORCA calendar list` shows; add an offset to be sure. Use a ref from `ORCA calendar list`; with the series' own ref, `--start` sets the first occurrence's day |
| Find someone's email by name | `ORCA contacts find '<name>'` (with several matches, ask which one) |
| Find, read, or download Drive files | `ORCA drive search '<words>' [--in <folder>]`, `ORCA drive list <folder>`, `ORCA drive read <file>` (Docs, Sheets, Slides, and PDFs as text), `ORCA drive read --download <file>` saves it |
| Upload, file, or share Drive files | `ORCA drive upload <path> [--folder <folder>] [--convert]`, `ORCA drive mkdir '<name>'`, `ORCA drive move <file> <folder>`, `ORCA drive share <file> --with <emails> --role reader\|commenter\|writer` |
| Read or create a Google Doc | `ORCA docs read <doc>` (includes comments and pending suggestions), `ORCA docs create '<title>' --body-file <md>`, `ORCA docs append <doc> --body-file <md>` |
| Proofread, edit, or comment on a Google Doc | `ORCA docs replace <doc> --pairs-file - --suggest` with `[{"old":"exact text","new":"fix"}]` so your owner accepts or rejects each fix (copy `old` verbatim from `docs read`); `ORCA docs comment <doc> --on '<exact quote>' --body '<text>'` notes without editing |
| Read or write a Google Sheet | `ORCA sheets read <sheet> [--tab '<name>'] [--range A1:F50]`, `ORCA sheets write\|append <sheet> --values '[[...]]'`, `ORCA sheets upsert <sheet> --key <column> --values ...`, `ORCA sheets create '<title>'` |

## Attribution

When someone other than your owner asked, `ORCA gmail draft`, `ORCA calendar create`, and `ORCA docs comment` automatically end what you write with `"asked by <name> via <you>"`, and `ORCA drive share` puts it in the invite email.
