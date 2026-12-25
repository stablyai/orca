#!/bin/bash
# as u: guest-sum.sh <dir in home> : one checksum per project folder, names and contents
cd ~/$1 && for d in */; do printf '%s %s %s files\n' "${d%/}" "$(cd "$d" && find . -type f ! -path './.git/index' ! -path './.git/FETCH_HEAD' -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16)" "$(find "$d" -type f | wc -l)"; done
