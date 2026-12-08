# Knowledge implementation provenance

The YAML parsing behavior in `knowledge-yaml.ts` is adapted from
OpenClaw `extensions/knowledge/src/files.ts` at commit
`abf9cff73c05ce4c59acfa459b40cfc19b6f653a`.
The record contract follows the accompanying Knowledge Base Specification
and OpenClaw's `extensions/knowledge/src/model.ts`.
Ontology composition is adapted from `extensions/knowledge/src/ontology.ts`
at the same revision. `knowledge-default.json` is the shipped
`extensions/knowledge/ontologies/knowledge-default.yaml` vocabulary converted
to JSON, originally adapted from gbrain-base-v2 at
`7cdc3e30a898665a8c87b0c06937f6366f759f6c`.
The isolated-index and checkpoint-ref Git publication protocol is adapted
from OpenClaw `extensions/knowledge/src/git-history.ts` at the same revision,
using Orca's process runner and Git 2.25-compatible ref transactions.

Exact Unicode boundary checks and whole-source, bounded-memory evidence reads
follow OpenClaw `extensions/knowledge/src/body-edit.ts` and
`extensions/knowledge/src/evidence-read.ts` at the same revision, adapted to
Orca's asynchronous checked-file reader and record-fenced query surface.

Authored-link parsing, resolution and page-budget behavior follow OpenClaw
`extensions/knowledge/src/markdown-links.ts` and
`extensions/knowledge/src/page-budget.ts` at the same revision, adapted to
Orca's scoped record catalog and publication boundary.

Structured date intervals, scoped temporal projections, and entity-source timeline
grouping follow OpenClaw `extensions/knowledge/src/temporal-query.ts` and
`chronicle*.ts` at the same revision, adapted to Orca's checked catalog,
partition-bound query operation and SQLite wrapper.

Metadata-only annotations and support validation follow OpenClaw
`extensions/knowledge/src/annotations.ts`, `model.ts`, `merge.ts` and
`storage-edits.ts` at the same revision, using Orca’s existing fenced
publication, evidence verification and scoped catalog.

Atomic section extraction and parser-position link preservation follow OpenClaw
`extensions/knowledge/src/page-extract.ts` and `markdown-links.ts` at the same
revision, adapted to Orca’s common Markdown parser, scoped link graph, and
multi-record publication journal.

Structural verification follows the behavior of OpenClaw
`extensions/knowledge/src/verification.ts` at the same revision, using Orca's
scoped catalog, authored-link graph and reconciled keyword projection.

MIT License

Copyright (c) 2026 OpenClaw Foundation
Copyright (c) 2026 Garry Tan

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
