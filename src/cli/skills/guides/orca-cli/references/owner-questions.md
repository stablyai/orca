# Questions for your owner

Your owner reads them in the Inbox tab in Orca. Use a **question** when you need their decision on something that can wait: record it with `ORCA question add` and keep working on what does not depend on it. Do not stop and wait, and do not use it for anything that blocks all your work: finish your turn and say what you need instead. Run it from your own Orca terminal pane or chat.

```text
ORCA question add --title '<the question>' [--context '<what your owner needs to decide>' | --context-file <path>] [--option '<label> | <detail>']... [--recommended <n>]
ORCA question update <id> [--title '<the question>'] [--context '<text>' | --context-file <path>] [--option '<label> | <detail>']... [--recommended <n>]
ORCA question list [--all] [--json]
ORCA question remove <id> [--note '<text>' | --note-file <path>]
```

- Single-quote every text value (`--title`, `--context`, `--option`, `--note`), or the shell may run words in backticks. Write an apostrophe as `'\''` in Bash, zsh or fish (in fish, double backslashes first), and double it in PowerShell, curly ones too. cmd.exe needs double quotes. For context with quotes, backticks or several lines, or in PowerShell and cmd.exe with embedded quotes, a trailing backslash, `%` or `!`, write it to a file with your file tool and pass `--context-file <path>` (`--note-file` for a note). Never use heredocs (`<<`) or here-strings; they can hang the shell.
- `question add` prints the id. Put the question in `--title` (up to 200 characters) and the detail in `--context`; each `--option` is a quick reply, and `--recommended` is the number of the one you suggest, counting from 1.
- Your owner answers a question in Orca. The answer arrives as mail from `orca:questions`, with the subject `Answer: <title>`; read it with `ORCA orchestration check`, as any mail.
- Once you recorded the answer where it matters (in your plan, your notes or the code), run `ORCA question remove <id>`. Your owner may archive a question without answering: no answer arrives, and it reads as removed. A removed question stays in `question list --all` as history.
- `question update` fixes a wrong or stale question while it is still waiting; giving any `--option` replaces all the options, and `--recommended` works only together with the options, so to change the recommendation resend every `--option`. After it is answered, add a new one.
- You see and change only your own questions.

## Writing to your owner

Your owner reads in a narrow pane, with none of your context.

- One point per message. Two unrelated results are two messages.
- The title is the point: one phrase on what changed for the reader.
- The first line unpacks the title; every bullet after it supports the point.
- One thought per bullet. Leave out habit lines such as "tests passed" and the story of how you got there.
- Write so it reads without context: avoid internal names such as branches, commits and file names.
- Ask only when your owner must decide, and give the options with your recommendation.
