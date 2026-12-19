# Panel contract

A hub panel is a script that answers a few verbs. Quibo runs it and draws what it prints.
The code is the source of truth: [`src/packages/quibo/src/panels/`](../../src/packages/quibo/src/panels/).

Start from a template in [`src/packages/quibo/examples/panels/`](../../src/packages/quibo/examples/panels/) (sample data only):

- `dbos-workflows.sh`: plain-text rows, row colours, row actions.
- `factory-health.sh`: JSON rows with columns, a row action and a panel action.

Copy one to `<hub>/panels/<name>.sh`.

## Where panels live

- `<hub>/panels/`, then `<engine>/panels/` (`engine` comes from `workspace.json`). The hub wins when names match.
- `<name>.sh` runs with `bash`, so it needs no executable bit. A file with no extension must be executable and is not supported on Windows.
- Other extensions, and names starting with `.` or `_`, are ignored. If `<name>` and `<name>.sh` sit in the same folder, `<name>` wins.
- Names: letters, digits, `-` and `_`, starting with a letter or digit, 64 characters at most.
- The file must really be inside `panels/` (a link pointing outside is rejected). Only the first 100 panels are listed.

## Running

- Arguments are passed directly, with no shell. The working directory is the hub root.
- The environment is inherited, plus `FACTORY_HUB` and `FACTORY_ENGINE` (when an engine is set).
- A non-zero exit is a failure, even if stdout looks valid.
- Output over 1 MiB kills the script. So does a timeout.

| Verb      | Arguments              | Timeout                | Stdout                            |
| --------- | ---------------------- | ---------------------- | --------------------------------- |
| `--meta`  |                        | 5 s                    | JSON object                       |
| `--rows`  |                        | 15 s                   | JSON table or tab-separated lines |
| `--data`  |                        | 15 s                   | any JSON                          |
| `--fetch` |                        | 60 s                   | ignored                           |
| `--run`   | `<actionKey> <rowKey>` | 60 s (25 s in the app) | short result message              |

The runner can append `--session <dir>`; the Quibo plugin does not send it today.

## `--meta`

```json
{
  "label": "DBOS workflows",
  "poll": 5,
  "refresh": 60,
  "cost": false,
  "background": false,
  "actions": [{ "key": "retry", "label": "Retry", "scope": "row", "danger": false }]
}
```

Every field is optional and unknown fields are ignored.

| Field        | Meaning                                                | Rules                                                     |
| ------------ | ------------------------------------------------------ | --------------------------------------------------------- |
| `label`      | Panel title                                            | 1 to 200 characters; default is the file name             |
| `icon`       | Icon name                                              | up to 200 characters                                      |
| `poll`       | Seconds between reads while the panel is open          | 0 to 86400; 0 or missing means 5; minimum 1               |
| `refresh`    | Seconds between fetches for the selected panel         | 0 to 86400; 0 or missing means 60; minimum 1              |
| `cost`       | What a fetch spends                                    | up to 200 characters; `false`, `null` or empty means free |
| `background` | Seconds between fetches when the panel is not selected | minimum 15; `false`, `0` or missing means never           |
| `actions`    | Buttons                                                | at most 12                                                |

Each action has `key` (same rule as panel names), `label` (1 to 200 characters), `scope` (`row` by default, or `panel`) and optional `danger`.

If `--meta` fails or is invalid, the panel is still listed with defaults and the error.

### Overrides

`workspace.json` can set any of these fields except `actions`. It wins over the script:

```json
{ "panels": { "meta": { "dbos-workflows": { "poll": 10, "cost": "1 API call" } } } }
```

Unknown fields make that entry invalid; it is ignored and reported. A panel with a cost never has a background interval.

## `--rows`

If the trimmed output starts with `{`, it is JSON:

```json
{
  "columns": ["Check", "State"],
  "rows": [{ "key": "disk", "cells": ["Disk", "ok"], "tone": "success" }]
}
```

- `columns` is optional.
- `key` is a string or number. `cells` are strings, numbers, booleans or `null`.
- `tone` is `neutral`, `success`, `warning`, `danger` or `accent`.
- More than 12 columns or cells is an error.

Otherwise each non-blank line is `key<TAB>cell<TAB>cell...`. A line with no tab is an error. Cells past 12 are dropped. ANSI colour anywhere in a line sets the row tone: red is `danger`, else yellow is `warning`, else green is `success`.

In both forms, at most 500 rows are kept. Rows with an empty, duplicate or over-500-character key are dropped. Cells are cut at 500 characters and ANSI codes are removed.

## `--data`

Any JSON document.

- Object: numbers become counters, other simple values become fields, and nested objects or arrays become their own sections (`parent / key`). Anything nested more than 4 levels is shown as JSON text.
- Array: a table. Columns are the item keys (at most 12, at most 500 rows). An item's `tone` colours its row. Items that are not objects go in a `value` column.
- Single value: one field called `value`.

At most 40 sections, 100 counters and 100 fields per section, and 500 characters per value. Empty sections are dropped.

### What the app shows

The app calls both `--rows` and `--data`, so a panel may implement just one. For the one you skip, exit non-zero and print nothing: the failure stays hidden while the other shows something. If neither works, the `--rows` error is shown.

The view trims further: 200 characters per value, 50 counters and 50 fields per section, and a total size budget. It says "Output was cut to fit" when rows or tables are dropped, but extra counters and fields are cut silently.

## `--fetch` and cost

`--fetch` refreshes whatever `--rows` and `--data` read, for example by filling a cache. Quibo runs `--meta` first.

- Quibo only schedules fetches while the panel view is open.
- The selected panel is fetched at once, then every `refresh` seconds. Others are fetched only if they set `background`.
- At most 2 fetches run at a time, never two for the same panel. The selected panel goes first.
- A panel with a `cost`, or a `--meta` or override error, is never fetched automatically. It is fetched only when the user presses "Fetch".

Cost only guards `--fetch`. `--rows` and `--data` run on every poll, so keep them cheap and free.

## `--run`

`$2` is the action key and `$3` the row key (empty for `panel` actions). Treat both as data; never `eval` them.

- The action must be declared in `--meta`. `row` actions need a selected row.
- A key or row containing NUL or longer than 2000 characters is rejected.
- The app asks for confirmation before every action. `danger: true` only makes it red.
- The first 200 characters of stdout are shown as the result.
- The same action on the same row cannot run twice at once.
- Every run is recorded (the last 100 are kept, 5 shown).

## Errors

| Problem                          | What you see                                                   |
| -------------------------------- | -------------------------------------------------------------- |
| Bad file in `panels/`            | a "panel skipped" message                                      |
| Unknown panel                    | `No such panel`                                                |
| Timeout                          | `<name> --<verb> timed out`                                    |
| Too much output                  | `<name> --<verb> printed too much`                             |
| Non-zero exit                    | `<name> --<verb> exited N:` and the end of stderr              |
| Bad output                       | the parse error, for example `line 3 has no tab after the key` |
| Undeclared action or missing row | `<name> has no such action`                                    |

For failures the app keeps the last 2000 characters of stderr and stdout so you can inspect them.
