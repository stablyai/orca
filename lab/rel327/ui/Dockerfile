FROM debian:12
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends openssh-server git procps chromium curl ca-certificates python3 locales iproute2 fonts-dejavu-core >/dev/null \
 && sed -i 's/# en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen >/dev/null \
 && mkdir -p /run/sshd && useradd -m -s /bin/bash tester && chmod 700 /home/tester
COPY entry.sh /entry.sh
COPY seed.sh /seed.sh
COPY agents/ /usr/local/bin/
COPY --from=node:22-bookworm /usr/local/bin/node /opt/labnode/node
COPY claude-stub.cjs /opt/labnode/
COPY strike.py /opt/labnode/
COPY logsh /usr/local/bin/logsh
RUN chmod 755 /entry.sh /seed.sh /usr/local/bin/*
RUN printf 'LANG=en_US.UTF-8\nORCA_BROWSER_EXECUTABLE=/usr/bin/chromium\n' > /etc/environment && su tester -c 'sh /seed.sh'
CMD ["/entry.sh"]
